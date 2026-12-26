//! A request that has passed every check of the contract. The generated types drop the limits of numbers and lists, and
//! the rule `solve-request-references`, so they are checked here (C-18).

use std::collections::{HashMap, HashSet};
use std::num::NonZeroU64;

use hn_specs::generated::solve_request::{SolveRequest, SolveRequestRulesItem as RuleItem};

const MAX_MINUTES: i64 = 44_640;
const MAX_SEED: i64 = 2_147_483_647;
const MAX_PRIORITY: u64 = 10;
const MAX_FIXED: usize = 512;
const MAX_TASKS: usize = 128;
const MAX_WINDOWS: usize = 64;
const MAX_RULES: usize = 64;

/// From `start` up to, and without, `end`.
#[derive(Clone, Copy)]
pub struct Span {
    pub start: i64,
    pub end: i64,
}

pub struct Fixed {
    pub id: String,
    pub span: Span,
}

pub struct Task {
    pub id: String,
    pub minutes: i64,
    pub windows: Vec<Span>,
    pub required: bool,
    pub priority: i64,
}

/// Tasks by their index.
pub enum RuleKind {
    Gap { tasks: Vec<usize>, minutes: i64 },
    Order { before: usize, after: usize },
}

pub struct Rule {
    pub id: String,
    pub kind: RuleKind,
}

pub struct Problem {
    pub seed: u64,
    pub fixed: Vec<Fixed>,
    pub tasks: Vec<Task>,
    pub rules: Vec<Rule>,
}

fn minutes(value: NonZeroU64) -> Option<i64> {
    i64::try_from(value.get())
        .ok()
        .filter(|&n| n <= MAX_MINUTES)
}

impl Problem {
    /// None when the request breaks a rule of the contract.
    pub fn new(request: &SolveRequest) -> Option<Self> {
        let horizon = minutes(request.horizon)?;
        let span = |start: i64, length: NonZeroU64| {
            let end = start.checked_add(minutes(length)?)?;
            (start >= 0 && end <= horizon).then_some(Span { start, end })
        };
        let sizes = (1..=MAX_TASKS).contains(&request.tasks.len())
            && request.fixed.len() <= MAX_FIXED
            && request.rules.len() <= MAX_RULES;
        if !sizes || !(0..=MAX_SEED).contains(&request.seed) {
            return None;
        }

        let fixed = request.fixed.iter().map(|block| {
            let span = span(block.start, block.minutes)?;
            let id = block.id.to_string();
            Some(Fixed { id, span })
        });
        let tasks = request.tasks.iter().map(|task| {
            if !(1..=MAX_WINDOWS).contains(&task.windows.len())
                || task.priority.get() > MAX_PRIORITY
            {
                return None;
            }
            let windows = task.windows.iter().map(|w| span(w.start, w.minutes));
            Some(Task {
                id: task.id.to_string(),
                minutes: minutes(task.minutes)?,
                windows: windows.collect::<Option<_>>()?,
                required: task.required,
                priority: task.priority.get() as i64,
            })
        });
        let (fixed, tasks) = (
            fixed.collect::<Option<Vec<_>>>()?,
            tasks.collect::<Option<Vec<_>>>()?,
        );

        let index: HashMap<&str, usize> = (tasks.iter().enumerate())
            .map(|(n, task)| (task.id.as_str(), n))
            .collect();
        let rules = request.rules.iter().map(|rule| match rule {
            RuleItem::Gap {
                id,
                minutes: gap,
                tasks,
            } => {
                let named = tasks.iter().map(|task| index.get(task.as_str()).copied());
                let named = named.collect::<Option<Vec<_>>>()?;
                let once = named.iter().collect::<HashSet<_>>().len() == named.len();
                let kind = RuleKind::Gap {
                    minutes: minutes(*gap)?,
                    tasks: named,
                };
                (once && tasks.len() >= 2).then_some(Rule {
                    id: id.to_string(),
                    kind,
                })
            }
            RuleItem::Order { id, before, after } => {
                let before = *index.get(before.as_str())?;
                let after = *index.get(after.as_str())?;
                let kind = RuleKind::Order { before, after };
                (before != after).then_some(Rule {
                    id: id.to_string(),
                    kind,
                })
            }
        });
        let rules = rules.collect::<Option<Vec<_>>>()?;

        let mut seen = HashSet::new();
        let unique = (fixed.iter().map(|block| &block.id))
            .chain(tasks.iter().map(|task| &task.id))
            .chain(rules.iter().map(|rule| &rule.id))
            .all(|id| seen.insert(id));
        let seed = request.seed as u64;
        unique.then_some(Self {
            seed,
            fixed,
            tasks,
            rules,
        })
    }
}
