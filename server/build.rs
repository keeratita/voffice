fn main() {
    // Re-embed static files when a production build or placeholder restore
    // changes them. rust-embed's proc-macro `include_bytes!` tracks only the old
    // hashed paths it saw last time, so newly hashed Angular chunks would leave
    // a stale client in incremental debug builds without directory watching.
    println!("cargo:rerun-if-changed=../client/dist");
    println!("cargo:rerun-if-changed=../assets/fonts");

    // The baked version tracks both the commit and the reproducibility override;
    // rerun so `/healthz` reports the revision that was actually built.
    println!("cargo:rerun-if-env-changed=VOFFICE_BUILD_VERSION");
    println!("cargo:rerun-if-changed=../.git/HEAD");

    let base = env!("CARGO_PKG_VERSION");
    let commit = std::process::Command::new("git")
        .args(["rev-parse", "--short=7", "HEAD"])
        .current_dir(concat!(env!("CARGO_MANIFEST_DIR"), "/.."))
        .output()
        .ok()
        .filter(|out| out.status.success())
        .map(|out| String::from_utf8_lossy(&out.stdout).trim().to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "dev".to_string());
    let version = std::env::var("VOFFICE_BUILD_VERSION")
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| format!("{base}-{commit}"));
    println!("cargo:rustc-env=VOFFICE_VERSION={version}");
}
