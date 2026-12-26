//! CP-SAT through the C interface of OR-Tools (`ortools/sat/c_api/cp_solver_c.h`), and the parts of its messages that
//! engined uses. The numbers are those of `cp_model.proto` and `sat_parameters.proto` in OR-Tools 9.15.
#![allow(unsafe_code)]

use std::ffi::{c_int, c_void};

use prost::Message;

#[derive(Clone, PartialEq, Message)]
pub struct Model {
    #[prost(message, repeated, tag = "2")]
    pub variables: Vec<Variable>,
    #[prost(message, repeated, tag = "3")]
    pub constraints: Vec<Constraint>,
    #[prost(message, optional, tag = "4")]
    pub objective: Option<Objective>,
    #[prost(message, optional, tag = "6")]
    pub hint: Option<Hint>,
}

#[derive(Clone, PartialEq, Message)]
pub struct Variable {
    /// Pairs of a first and a last value, in order and apart.
    #[prost(int64, repeated, tag = "2")]
    pub domain: Vec<i64>,
}

#[derive(Clone, PartialEq, Message)]
pub struct Constraint {
    /// It holds when all of these do. The literal `-v - 1` is "not `v`".
    #[prost(int32, repeated, tag = "2")]
    pub when: Vec<i32>,
    #[prost(oneof = "Kind", tags = "12, 19, 20")]
    pub kind: Option<Kind>,
}

#[derive(Clone, PartialEq, prost::Oneof)]
pub enum Kind {
    #[prost(message, tag = "12")]
    Linear(Linear),
    #[prost(message, tag = "19")]
    Interval(Interval),
    #[prost(message, tag = "20")]
    NoOverlap(NoOverlap),
}

/// The sum of `coeffs * vars` lies in `domain`.
#[derive(Clone, PartialEq, Message)]
pub struct Linear {
    #[prost(int32, repeated, tag = "1")]
    pub vars: Vec<i32>,
    #[prost(int64, repeated, tag = "2")]
    pub coeffs: Vec<i64>,
    #[prost(int64, repeated, tag = "3")]
    pub domain: Vec<i64>,
}

#[derive(Clone, PartialEq, Message)]
pub struct Interval {
    #[prost(message, optional, tag = "4")]
    pub start: Option<Expression>,
    #[prost(message, optional, tag = "5")]
    pub end: Option<Expression>,
    #[prost(message, optional, tag = "6")]
    pub size: Option<Expression>,
}

#[derive(Clone, PartialEq, Message)]
pub struct Expression {
    #[prost(int32, repeated, tag = "1")]
    pub vars: Vec<i32>,
    #[prost(int64, repeated, tag = "2")]
    pub coeffs: Vec<i64>,
    #[prost(int64, tag = "3")]
    pub offset: i64,
}

/// Intervals by the index of their constraint.
#[derive(Clone, PartialEq, Message)]
pub struct NoOverlap {
    #[prost(int32, repeated, tag = "1")]
    pub intervals: Vec<i32>,
}

/// Minimised.
#[derive(Clone, PartialEq, Message)]
pub struct Objective {
    #[prost(int32, repeated, tag = "1")]
    pub vars: Vec<i32>,
    #[prost(int64, repeated, tag = "4")]
    pub coeffs: Vec<i64>,
}

#[derive(Clone, PartialEq, Message)]
pub struct Hint {
    #[prost(int32, repeated, tag = "1")]
    pub vars: Vec<i32>,
    #[prost(int64, repeated, tag = "2")]
    pub values: Vec<i64>,
}

#[derive(Clone, PartialEq, Message)]
pub struct Parameters {
    #[prost(int32, optional, tag = "31")]
    pub random_seed: Option<i32>,
    /// Counts steps, not time.
    #[prost(double, optional, tag = "67")]
    pub max_deterministic_time: Option<f64>,
    #[prost(bool, optional, tag = "135")]
    pub catch_sigint_signal: Option<bool>,
    /// Takes turns between strategies in a fixed order, instead of only one.
    #[prost(bool, optional, tag = "136")]
    pub interleave_search: Option<bool>,
    #[prost(int32, optional, tag = "206")]
    pub num_workers: Option<i32>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, prost::Enumeration)]
#[repr(i32)]
pub enum Status {
    Unknown = 0,
    ModelInvalid = 1,
    Feasible = 2,
    Infeasible = 3,
    Optimal = 4,
}

#[derive(Clone, PartialEq, Message)]
pub struct Response {
    #[prost(enumeration = "Status", tag = "1")]
    pub status: i32,
    /// The value of each variable.
    #[prost(int64, repeated, tag = "2")]
    pub solution: Vec<i64>,
    #[prost(double, tag = "17")]
    pub deterministic_time: f64,
}

// "C-unwind": an exception of the C++ library then ends engined instead of being undefined.
unsafe extern "C-unwind" {
    fn SolveCpModelWithParameters(
        model: *const c_void,
        model_len: c_int,
        parameters: *const c_void,
        parameters_len: c_int,
        response: *mut *mut c_void,
        response_len: *mut c_int,
    );
    fn free(pointer: *mut c_void);
}

pub fn solve(model: &Model, parameters: &Parameters) -> Response {
    let (model, parameters) = (model.encode_to_vec(), parameters.encode_to_vec());
    let length = |bytes: &[u8]| c_int::try_from(bytes.len()).expect("a model far below 2 GiB");
    let (mut response, mut response_len) = (std::ptr::null_mut(), 0);
    // SAFETY: both inputs are valid for their lengths during the call, which only reads them, and both outputs point to
    // variables that live longer than the call.
    unsafe {
        SolveCpModelWithParameters(
            model.as_ptr().cast(),
            length(&model),
            parameters.as_ptr().cast(),
            length(&parameters),
            &mut response,
            &mut response_len,
        );
    }
    let length = usize::try_from(response_len).expect("a length");
    assert!(!response.is_null(), "the solver gave no answer");
    // SAFETY: the call has set `response` to a buffer of `response_len` bytes that nobody else uses.
    let decoded = Response::decode(unsafe { std::slice::from_raw_parts(response.cast(), length) });
    // SAFETY: that buffer comes from malloc (`strings::memdup`), is ours to free, and is not used after this.
    unsafe { free(response) };
    decoded.expect("an answer of the solver")
}
