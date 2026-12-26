//! Finds the best plan with CP-SAT, or the smallest list of things that cannot all hold (ADR-0021, ADR-0053).
//!
//! The solver runs on one thread, with the seed of the request, and stops after a number of steps and never after a
//! time: the same request always gives the same bytes.

use hn_specs::generated::solve_result::{SolveResult, SolveResultRefusedCode};

use crate::ffi::{
    Constraint, Expression, Hint, Interval, Kind, Linear, Model, NoOverlap, Objective, Parameters,
    Response, Status, Variable, solve as run,
};
use crate::plan;
use crate::problem::{Problem, RuleKind};

/// Steps of the solver, in its unit, for the plan and again for a conflict. The time that they take depends on the
/// machine and the request: 20 s was measured for the largest one. The time limit of hostd must stay well above that
/// (ADR-0053), so that it only ends an engined that hangs.
const PLAN_STEPS: f64 = 1.0;
const CONFLICT_STEPS: f64 = 1.0;

pub fn solve(problem: &Problem) -> SolveResult {
    let all = Scope::all(problem);
    let skeleton = plan::starts(problem);
    let Some(built) = Built::new(problem, &all) else {
        return conflict(problem); // a required task has no place at all
    };
    let mut model = built.model.clone();
    built.set_best(problem, &mut model);
    if let Some(starts) = &skeleton {
        built.set_hint(starts, &mut model);
    }
    let response = ask(problem, &model, PLAN_STEPS);
    let found = built.starts(&response.solution);
    match response.status() {
        Status::Optimal => plan::solved(problem, &found, true),
        Status::Infeasible => conflict(problem),
        // Stopped at the limit. The plan of the skeleton can still be the better one.
        Status::Feasible => {
            let best = skeleton.filter(|starts| value(problem, starts) > value(problem, &found));
            plan::solved(problem, &best.unwrap_or(found), false)
        }
        Status::Unknown => match skeleton {
            Some(starts) => plan::solved(problem, &starts, false),
            None => SolveResult::Refused {
                code: SolveResultRefusedCode::Limit,
            },
        },
        Status::ModelInvalid => panic!("the solver refused the model"),
    }
}

fn ask(problem: &Problem, model: &Model, steps: f64) -> Response {
    let parameters = Parameters {
        random_seed: Some(problem.seed as i32), // at most 2^31 - 1
        max_deterministic_time: Some(steps),
        catch_sigint_signal: Some(false),
        interleave_search: Some(true),
        num_workers: Some(1),
    };
    run(model, &parameters)
}

/// What makes one plan better than another: the priorities of what it places, then how early that starts.
fn value(problem: &Problem, starts: &[Option<i64>]) -> (i64, i64) {
    let placed = (starts.iter().zip(&problem.tasks)).filter(|(start, _)| start.is_some());
    let priorities = placed.map(|(_, task)| task.priority).sum();
    (priorities, -starts.iter().flatten().sum::<i64>())
}

/// The parts of a request that a model holds, by their index.
struct Scope {
    fixed: Vec<bool>,
    tasks: Vec<bool>,
    rules: Vec<bool>,
}

impl Scope {
    fn all(problem: &Problem) -> Self {
        Self {
            fixed: vec![true; problem.fixed.len()],
            tasks: vec![true; problem.tasks.len()],
            rules: vec![true; problem.rules.len()],
        }
    }
}

/// The variables of a task that can have a place.
struct Place {
    start: i32,
    first: i64,
    /// Whether it is placed. None for a required task, which always is.
    placed: Option<i32>,
}

struct Built {
    model: Model,
    places: Vec<Option<Place>>,
}

impl Built {
    /// None when a required task has no place, whatever the others do.
    fn new(problem: &Problem, scope: &Scope) -> Option<Self> {
        let mut model = Model::default();
        let mut places = Vec::new();
        for (n, task) in problem.tasks.iter().enumerate() {
            let domain = if scope.tasks[n] {
                domain(problem, scope, n)
            } else {
                Vec::new()
            };
            let Some(&first) = domain.first() else {
                if scope.tasks[n] && task.required {
                    return None;
                }
                places.push(None);
                continue;
            };
            let start = variable(&mut model, domain);
            let placed = (!task.required).then(|| variable(&mut model, vec![0, 1]));
            // Without a place its start means nothing, so it has one value.
            if let Some(placed) = placed {
                let kind = linear(&[(start, 1)], [first, first]);
                constrain(&mut model, vec![-placed - 1], kind);
            }
            places.push(Some(Place {
                start,
                first,
                placed,
            }));
        }
        let mut built = Self { model, places };
        built.apart(problem, 0..problem.tasks.len(), 0);
        for (rule, _) in (problem.rules.iter().zip(&scope.rules)).filter(|(_, held)| **held) {
            match &rule.kind {
                RuleKind::Gap { tasks, minutes } => {
                    built.apart(problem, tasks.iter().copied(), *minutes);
                }
                RuleKind::Order { before, after } => built.order(problem, *before, *after),
            }
        }
        Some(built)
    }

    /// At least `gap` minutes between any two of these tasks.
    fn apart(&mut self, problem: &Problem, tasks: impl Iterator<Item = usize>, gap: i64) {
        let mut intervals = Vec::new();
        for n in tasks {
            let Some(place) = &self.places[n] else {
                continue;
            };
            // As if it took the gap behind it too.
            let size = problem.tasks[n].minutes + gap;
            let at = |offset| Expression {
                vars: vec![place.start],
                coeffs: vec![1],
                offset,
            };
            let kind = Kind::Interval(Interval {
                start: Some(at(0)),
                end: Some(at(size)),
                size: Some(Expression {
                    offset: size,
                    ..Expression::default()
                }),
            });
            intervals.push(self.model.constraints.len() as i32);
            let when = place.placed.into_iter().collect();
            constrain(&mut self.model, when, kind);
        }
        let kind = Kind::NoOverlap(NoOverlap { intervals });
        constrain(&mut self.model, Vec::new(), kind);
    }

    fn order(&mut self, problem: &Problem, before: usize, after: usize) {
        let (Some(first), Some(then)) = (&self.places[before], &self.places[after]) else {
            return;
        };
        let minutes = problem.tasks[before].minutes;
        let when = first.placed.into_iter().chain(then.placed).collect();
        let kind = linear(&[(then.start, 1), (first.start, -1)], [minutes, i64::MAX]);
        constrain(&mut self.model, when, kind);
    }

    /// Asks for the best plan. One more point of priority always counts more than all starts together.
    fn set_best(&self, problem: &Problem, model: &mut Model) {
        let latest = |place: &Place| {
            *model.variables[place.start as usize]
                .domain
                .last()
                .unwrap_or(&0)
        };
        let weight = 1 + self.places.iter().flatten().map(latest).sum::<i64>();
        let (mut vars, mut coeffs) = (Vec::new(), Vec::new());
        for (place, task) in self.places.iter().zip(&problem.tasks) {
            let Some(place) = place else { continue };
            vars.push(place.start);
            coeffs.push(1);
            if let Some(placed) = place.placed {
                // `first` takes back the start that it has without a place.
                vars.push(placed);
                coeffs.push(place.first - weight * task.priority);
            }
        }
        model.objective = Some(Objective { vars, coeffs });
    }

    fn set_hint(&self, starts: &[Option<i64>], model: &mut Model) {
        let mut hint = Hint::default();
        for (place, start) in self.places.iter().zip(starts) {
            let Some(place) = place else { continue };
            hint.vars.push(place.start);
            hint.values.push(start.unwrap_or(place.first));
            if let Some(placed) = place.placed {
                hint.vars.push(placed);
                hint.values.push(start.is_some().into());
            }
        }
        model.hint = Some(hint);
    }

    /// The start of each task in a solution. An empty solution places nothing.
    fn starts(&self, solution: &[i64]) -> Vec<Option<i64>> {
        let value = |variable: i32| solution.get(variable as usize).copied();
        let start = |place: &Option<Place>| {
            let place = place.as_ref()?;
            let placed = place.placed.is_none_or(|placed| value(placed) == Some(1));
            value(place.start).filter(|_| placed)
        };
        self.places.iter().map(start).collect()
    }
}

fn variable(model: &mut Model, domain: Vec<i64>) -> i32 {
    model.variables.push(Variable { domain });
    model.variables.len() as i32 - 1
}

fn constrain(model: &mut Model, when: Vec<i32>, kind: Kind) {
    let kind = Some(kind);
    model.constraints.push(Constraint { when, kind });
}

fn linear(terms: &[(i32, i64)], domain: [i64; 2]) -> Kind {
    Kind::Linear(Linear {
        vars: terms.iter().map(|term| term.0).collect(),
        coeffs: terms.iter().map(|term| term.1).collect(),
        domain: domain.to_vec(),
    })
}

/// The starts at which the task `n` lies in a window and on no fixed block, as pairs of a first and a last one.
fn domain(problem: &Problem, scope: &Scope, n: usize) -> Vec<i64> {
    let task = &problem.tasks[n];
    let mut windows: Vec<(i64, i64)> = (task.windows.iter())
        .map(|window| (window.start, window.end - task.minutes))
        .filter(|(first, last)| first <= last)
        .collect();
    windows.sort_unstable();
    let mut blocks: Vec<(i64, i64)> = (problem.fixed.iter().zip(&scope.fixed))
        .filter(|(_, held)| **held)
        .map(|(block, _)| (block.span.start - task.minutes + 1, block.span.end - 1))
        .collect();
    blocks.sort_unstable();
    let mut domain: Vec<i64> = Vec::new();
    let mut add = |first: i64, last: i64| match domain.last_mut() {
        Some(end) if *end + 1 == first => *end = last,
        _ => domain.extend([first, last]),
    };
    let mut next = 0; // every start before this is decided
    for (first, last) in windows {
        next = next.max(first);
        for &(from, to) in blocks.iter().take_while(|(from, _)| *from <= last) {
            if from > next {
                add(next, from - 1);
            }
            next = next.max(to + 1);
        }
        if next <= last {
            add(next, last);
        }
        next = next.max(last + 1);
    }
    domain
}

/// One thing of a request that can be left out while looking for a conflict.
#[derive(Clone, Copy)]
enum Part {
    Fixed(usize),
    Task(usize),
    Rule(usize),
}

struct Search<'a> {
    problem: &'a Problem,
    steps: f64,
}

/// No plan has every required task. Finds fixed blocks, required tasks and rules that cannot all hold, and as few that
/// the others can without any one of them, unless the steps run out (QuickXplain, Junker 2004).
fn conflict(problem: &Problem) -> SolveResult {
    let required = |n: &usize| problem.tasks[*n].required;
    let rule = |n: &usize| match &problem.rules[*n].kind {
        RuleKind::Gap { tasks, .. } => tasks.iter().filter(|n| required(n)).count() > 1,
        RuleKind::Order { before, after } => required(before) && required(after),
    };
    let parts: Vec<Part> = (0..problem.fixed.len())
        .map(Part::Fixed)
        .chain((0..problem.tasks.len()).filter(required).map(Part::Task))
        .chain((0..problem.rules.len()).filter(rule).map(Part::Rule))
        .collect();
    let mut search = Search {
        problem,
        steps: CONFLICT_STEPS,
    };
    let mut found = search.smallest(&mut Vec::new(), false, &parts);
    found.sort_unstable_by_key(|part| match *part {
        Part::Fixed(n) => (0, n),
        Part::Task(n) => (1, n),
        Part::Rule(n) => (2, n),
    });
    let ids = found.into_iter().map(|part| match part {
        Part::Fixed(n) => plan::id(&problem.fixed[n].id),
        Part::Task(n) => plan::id(&problem.tasks[n].id),
        Part::Rule(n) => plan::id(&problem.rules[n].id),
    });
    SolveResult::Infeasible {
        conflict: ids.collect(),
    }
}

impl Search<'_> {
    /// The parts of `parts` that a conflict needs beside those in `held`. Both together are known to be one.
    /// `new` says that `held` has grown since it was last asked about.
    fn smallest(&mut self, held: &mut Vec<Part>, new: bool, parts: &[Part]) -> Vec<Part> {
        if new && self.is_conflict(held) {
            return Vec::new();
        }
        if parts.len() < 2 {
            return parts.to_vec();
        }
        let (left, right) = parts.split_at(parts.len() / 2);
        let before = held.len();
        held.extend(left);
        let mut found = self.smallest(held, true, right);
        held.truncate(before);
        held.extend(&found);
        let more = self.smallest(held, !found.is_empty(), left);
        held.truncate(before);
        found.extend(more);
        found
    }

    /// False also when the steps run out: then the list stays longer than it could be, and is still a conflict.
    fn is_conflict(&mut self, parts: &[Part]) -> bool {
        let mut scope = Scope {
            fixed: vec![false; self.problem.fixed.len()],
            tasks: vec![false; self.problem.tasks.len()],
            rules: vec![false; self.problem.rules.len()],
        };
        for part in parts {
            match *part {
                Part::Fixed(n) => scope.fixed[n] = true,
                Part::Task(n) => scope.tasks[n] = true,
                Part::Rule(n) => scope.rules[n] = true,
            }
        }
        let Some(built) = Built::new(self.problem, &scope) else {
            return true;
        };
        if self.steps <= 0.0 {
            return false;
        }
        let response = ask(self.problem, &built.model, self.steps);
        self.steps -= response.deterministic_time;
        response.status() == Status::Infeasible
    }
}
