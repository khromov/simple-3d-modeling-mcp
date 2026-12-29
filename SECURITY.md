# Security policy

## Supported versions

Security fixes go into the latest release, on npm (`sketchpad-3d-model-mcp`) and as the Claude Desktop extension (`sketchpad-3d.mcpb`). Please check that you can still see the problem there.

## Reporting a vulnerability

Please do not open a public issue. Report the vulnerability privately through GitHub: <https://github.com/khromov/sketchpad-3d-model-mcp/security/advisories/new>

It helps to include the version, your operating system and MCP client, and a model, tool call or request that shows the problem.

What to expect:

- an answer within 14 days
- a fix or a plan for one, and an agreed date for the disclosure, normally within 90 days of the report
- credit in the published advisory, unless you would rather not be named

## What counts as a vulnerability

The server runs on your computer with your rights, and an AI assistant decides what it is asked to do. The models it gets may come from somebody you do not know. So these are the promises that matter most, and a way around any of them is a vulnerability:

- A model can only read files that it names in `include`, `use`, `import()` or `surface()`, and no hidden ones (such as `.env` or a key in `~/.ssh`).
- `export` and `save_scad_file` do not replace an existing file unless they are told to, and only write the file types they are meant for.
- The viewer only listens on `127.0.0.1`, and other websites open in your browser cannot read from it or control it.
- Code and text from a model are never run as script in the viewer page.

A model that is slow, uses a lot of memory or makes OpenSCAD crash is a bug: please open a normal [issue](https://github.com/khromov/sketchpad-3d-model-mcp/issues) for it. Vulnerabilities in OpenSCAD itself are best reported to [OpenSCAD](https://github.com/openscad/openscad), but tell us too if they matter here.

## Checking a download

Releases after 1.0.1 come with signed build provenance, which shows that a file was built from this repository by its release workflow. For the Claude Desktop extension, use the [GitHub CLI](https://cli.github.com/):

```bash
gh attestation verify sketchpad-3d.mcpb --repo khromov/sketchpad-3d-model-mcp \
  --signer-workflow khromov/sketchpad-3d-model-mcp/.github/workflows/release.yml
```

For the npm package, run `npm audit signatures` in a project that has it installed.
