//! Places the tasks one by one, the most important first, each as early as it can be.
//!
//! This is the skeleton's engine. It never says that its plan is the best one, and it does not look for a conflict: when
//! a required task finds no place it answers `limit`, because another order might have worked. CP-SAT does both; it
//! starts from this plan (`cpsat.rs`).

use hn_specs::generated::solve_result::{
    SolveResult, SolveResultSolvedPlacedItem as Placed,
    SolveResultSolvedPlacedItemReasonsItem as Reason, SolveResultSolvedUnplacedItem as Unplaced,
};

use crate::problem::{Problem, RuleKind, Span};

const MAX_REASONS: usize = 16;

/// Something that keeps a task from a start.
struct Obstacle<'a> {
    id: &'a str,
    is_rule: bool,
    /// The first start behind it. None when it forbids every later start too.
    clear: Option<i64>,
}

/// An id of the request in a type of the result. Both have the same grammar.
pub fn id<T: TryFrom<String>>(id: &str) -> T {
    T::try_from(id.to_owned()).unwrap_or_else(|_| unreachable!("the request had this id"))
}

/// Orders equal tasks by the seed (splitmix64).
fn shuffle(seed: u64, n: usize) -> u64 {
    let mut z = (seed << 8 | n as u64).wrapping_mul(0x9e37_79b9_7f4a_7c15);
    z = (z ^ z >> 30).wrapping_mul(0xbf58_476d_1ce4_e5b9);
    z = (z ^ z >> 27).wrapping_mul(0x94d0_49bb_1331_11eb);
    z ^ z >> 31
}

/// The tasks in the order to place them. A task waits for one that an order rule puts before it, but no required task
/// waits for one that is not. In a circle of rules nobody waits.
fn order(problem: &Problem) -> Vec<usize> {
    let mut left: Vec<usize> = (0..problem.tasks.len()).collect();
    left.sort_by_key(|&n| {
        let task = &problem.tasks[n];
        (!task.required, -task.priority, shuffle(problem.seed, n), n)
    });
    let mut order = Vec::new();
    while !left.is_empty() {
        let waits = |n: usize| {
            problem.rules.iter().any(|rule| match rule.kind {
                RuleKind::Order { before, after } => {
                    let first = problem.tasks[before].required || !problem.tasks[after].required;
                    after == n && first && left.contains(&before)
                }
                RuleKind::Gap { .. } => false,
            })
        };
        let next = left.iter().position(|&n| !waits(n)).unwrap_or(0);
        order.push(left.remove(next));
    }
    order
}

/// The start of each task, or none when it has no place. None when a required task found none.
pub fn starts(problem: &Problem) -> Option<Vec<Option<i64>>> {
    let mut starts = vec![None; problem.tasks.len()];
    for n in order(problem) {
        starts[n] = earliest(problem, &starts, n);
        if problem.tasks[n].required && starts[n].is_none() {
            return None;
        }
    }
    Some(starts)
}

/// The result for a plan that keeps every rule.
pub fn solved(problem: &Problem, starts: &[Option<i64>], optimal: bool) -> SolveResult {
    let (mut placed, mut unplaced) = (Vec::new(), Vec::new());
    for (n, task) in problem.tasks.iter().enumerate() {
        match starts[n] {
            Some(start) => placed.push(Placed {
                id: id(&task.id),
                start,
                reasons: reasons(problem, starts, n, start - 1),
            }),
            None => unplaced.push(Unplaced { id: id(&task.id) }),
        }
    }
    SolveResult::Solved {
        optimal,
        placed,
        unplaced,
    }
}

/// The first start of the task `n` beside what is placed already.
fn earliest(problem: &Problem, starts: &[Option<i64>], n: usize) -> Option<i64> {
    let task = &problem.tasks[n];
    let mut windows = task.windows.clone();
    windows.sort_unstable_by_key(|window| window.start);
    let mut start = 0;
    for window in windows {
        start = start.max(window.start);
        while start + task.minutes <= window.end {
            let obstacles = obstacles(problem, starts, n, start);
            if obstacles.is_empty() {
                return Some(start);
            }
            for obstacle in obstacles {
                start = start.max(obstacle.clear?);
            }
        }
    }
    None
}

/// Everything but its windows that keeps the task `n` from `start`, in the order of the request.
fn obstacles<'a>(
    problem: &'a Problem,
    starts: &[Option<i64>],
    n: usize,
    start: i64,
) -> Vec<Obstacle<'a>> {
    let end = start + problem.tasks[n].minutes;
    let near = |other: Span, gap: i64| start < other.end + gap && other.start < end + gap;
    let span = |other: usize| {
        let start = starts[other].filter(|_| other != n)?;
        let end = start + problem.tasks[other].minutes;
        Some(Span { start, end })
    };
    let blocked = |id: &'a str, span: Span| {
        near(span, 0).then_some(Obstacle {
            id,
            is_rule: false,
            clear: Some(span.end),
        })
    };
    let blocks = (problem.fixed.iter()).filter_map(|block| blocked(&block.id, block.span));
    let tasks = (problem.tasks.iter().enumerate())
        .filter_map(|(other, task)| blocked(&task.id, span(other)?));
    let rules = problem.rules.iter().filter_map(|rule| {
        let clear = match &rule.kind {
            RuleKind::Gap { tasks, minutes } if tasks.contains(&n) => {
                let others = tasks.iter().filter_map(|&other| span(other));
                let ends = others.filter(|&other| near(other, *minutes));
                Some(ends.map(|other| other.end + minutes).max()?)
            }
            RuleKind::Order { before, after } if *after == n => Some(span(*before)?.end)
                .filter(|&end| start < end)
                .map(Some)?,
            RuleKind::Order { before, after } if *before == n => {
                (span(*after)?.start < end).then_some(None)?
            }
            _ => return None,
        };
        Some(Obstacle {
            id: &rule.id,
            is_rule: true,
            clear,
        })
    });
    blocks.chain(tasks).chain(rules).collect()
}

/// Why the task `n` cannot start at `start`, one minute before its place in the plan.
fn reasons(problem: &Problem, starts: &[Option<i64>], n: usize, start: i64) -> Vec<Reason> {
    let task = &problem.tasks[n];
    let inside = (task.windows.iter())
        .any(|window| window.start <= start && start + task.minutes <= window.end);
    let window = (!inside).then_some(Reason::Window);
    let others = (obstacles(problem, starts, n, start).into_iter()).map(|obstacle| {
        if obstacle.is_rule {
            Reason::Rule(id(obstacle.id))
        } else {
            Reason::Blocked(id(obstacle.id))
        }
    });
    window.into_iter().chain(others).take(MAX_REASONS).collect()
}
