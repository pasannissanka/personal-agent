//! hn-jail binary stub: spawned by hostd launcher only. Fails closed (C-07).

fn main() {
    eprintln!("hn-jail stub: no sandbox implemented; refusing to run");
    std::process::exit(2);
}
