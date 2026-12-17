{
  description = "NEXUS — experimental global cyber threat intelligence terminal (reproducible toolchain)";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    rust-overlay = {
      url = "github:oxalica/rust-overlay";
      inputs.nixpkgs.follows = "nixpkgs";
    };
    flake-utils.url = "github:numtide/flake-utils";
  };

  outputs = { self, nixpkgs, rust-overlay, flake-utils }:
    flake-utils.lib.eachDefaultSystem (system:
      let
        pkgs = import nixpkgs {
          inherit system;
          overlays = [ (import rust-overlay) ];
        };

        # Rust stable with the browser analytics target. The nixpkgs revision is
        # pinned by flake.lock once `nix flake lock` has been run on a Nix host.
        rust = pkgs.rust-bin.stable.latest.default.override {
          targets = [ "wasm32-unknown-unknown" ];
        };

        # nixpkgs renamed Zig packages across releases; prefer 0.14.1 to match
        # the gateway's tested compiler.
        zig = pkgs.zig_0_14 or pkgs.zig;

        nodejs = pkgs.nodejs;

        nativeLibraries = with pkgs; [
          openssl
          stdenv.cc.cc.lib
          zlib
        ];
      in {
        devShells.default = pkgs.mkShell {
          name = "nexus-dev";
          packages = [
            zig
            rust
            nodejs
            pkgs.nats-server
            pkgs.clickhouse
            pkgs.flatbuffers
            pkgs.pkg-config
            pkgs.gcc
            pkgs.gnumake
            pkgs.git
            pkgs.curl
            pkgs.jq
            pkgs.python3
          ];
          shellHook = ''
            export LD_LIBRARY_PATH="${pkgs.lib.makeLibraryPath nativeLibraries}:''${LD_LIBRARY_PATH:-}"
            echo "NEXUS dev shell"
            echo "  zig:  $(zig version)"
            echo "  rust: $(rustc --version) (targets: wasm32-unknown-unknown)"
            echo "  node: $(node --version)"
            echo "  nats: $(nats-server --version)"
            echo "  clickhouse: $(clickhouse --version | head -n 1)"
          '';
        };

        formatter = pkgs.nixfmt-rfc-style;
      });
}
