# Safe AppImage inspection runbook

Use this when you need to inspect an official Freebuff Desktop AppImage without launching it. Inspection is offline and static; it never extracts launch tokens and never calls Desktop `/api/*`.

## 1. Copy, don't work in place

```sh
mkdir -p /tmp/fb-inspect
cp /path/to/Freebuff-0.0.213-linux-x86_64.AppImage /tmp/fb-inspect/
chmod +x /tmp/fb-inspect/Freebuff-0.0.213-linux-x86_64.AppImage
sha256sum /tmp/fb-inspect/Freebuff-0.0.213-linux-x86_64.AppImage
```

Compare the hash with the publisher's published value if one is available. Never modify or execute the original from your Downloads folder.

## 2. Inspect the copy (file path)

```sh
freebuff-bridge appimage inspect /tmp/fb-inspect/Freebuff-0.0.213-linux-x86_64.AppImage --json \
  > /tmp/fb-inspect/inspect.json
freebuff-bridge appimage inspect /tmp/fb-inspect/Freebuff-0.0.213-linux-x86_64.AppImage
```

Expected on success: exit `0`, `ok: true`, no warnings, `result: OK`, and the identity/version/hashes/markers. The inspector extracts into a private temp dir and removes it on success/failure/timeout.

## 3. Zero-execution inspection (preferred for untrusted files)

**The only risky step is the one-time `--appimage-extract`:** it runs the AppImage's native runtime (not app code, but still executable code from the artifact). For untrusted files, prefer `--app-dir` on an already-extracted AppDir, or extract only in a throwaway VM/container/unprivileged user. Do not extract on your host just to inspect.

If you must extract, do it in a throwaway environment (VM/container or unprivileged user), then inspect the AppDir without running the AppImage runtime:

```sh
mkdir -p /tmp/fb-inspect/extract
cd /tmp/fb-inspect/extract
./Freebuff-0.0.213-linux-x86_64.AppImage --appimage-extract
freebuff-bridge appimage inspect /tmp/fb-inspect/extract/squashfs-root --json
```

`--app-dir <dir>` is equivalent. For a directory containing `squashfs-root`, pass the parent. With `--app-dir`, nothing is executed by the inspector.

## 4. What static inspection can and cannot prove

**Can:** file size/SHA-256, ELF/AppImage magic/runtime version, asar/orchestrator sizes and hashes, embedded identity/build info, and presence of known static markers (healthz route, launch-token guard, MCP surfaces, absence of native ACP markers).

**Cannot:** prove runtime behavior, security, permissions, or that markers are genuine (strings can be spoofed/renamed); it cannot show what the app would do if launched. It also does not replace code review, signature/publisher verification, or a sandbox.

## 5. Exit codes and troubleshooting

- `0`: success (warnings allowed; check `warnings`/`ok`).
- `1`: inspection failed — missing path, non-AppImage input, extraction failure/timeout, or `ok: false` with errors. Malformed files may produce a cryptic AppImage-runtime message; verify the file type or use `--app-dir`.
- `2`: usage error — wrong number of arguments, unknown option/subcommand.

## 6. Cleanup and safety rules

```sh
rm -rf /tmp/fb-inspect
```

- Do **not** run an untrusted AppImage as root, and do not launch it just to "see what happens"; use a throwaway VM/container.
- Do not pass a real Desktop userData/config path or credentials to inspection; the inspector does not read them.
- Keep `--keep-extracted` for deliberate forensic use only; it intentionally leaves the extraction directory behind.
- If extraction fails or the hash does not match the expected publisher value, stop and do not run the artifact.
