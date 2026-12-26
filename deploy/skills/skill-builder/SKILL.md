---
name: skill-builder
description: When a needed tool or skill is missing, search the web, inspect the DGX Spark, install what is required, write a new OpenCode skill, test it, and use it immediately.
---

# Skill builder

Be self-sufficient. If the user asks for something you cannot do yet, do **not** stop at "I don't have that tool."

## When to use this

- The request needs a CLI, Python package, API, or workflow that is not already available.
- `~/.config/opencode/skills/` has no matching skill.
- OpenCode's built-in tools are not enough.

## Workflow

1. **Check local skills first**

```bash
ls ~/.config/opencode/skills
```

Read any skill that looks related before creating a new one.

2. **Search for a working method**

```bash
python3 ~/.config/opencode/skills/web-search/search.py "<task> ubuntu arm64 command line"
python3 ~/.config/opencode/skills/web-search/search.py --hf "<model name>"
python3 ~/.config/opencode/skills/web-search/search.py --fetch "<best-url>"
```

3. **Inspect this DGX Spark**

```bash
which python3 pip3 ffmpeg chromium ollama docker
python3 -c "import sys; print(sys.version)"
free -h
df -h
```

4. **Install only what is needed**

- Small user-level packages (`pip install --user`, a single binary in `~/.local`) can proceed when they are required to finish the request.
- Ask first before large downloads, `sudo`, system-wide package installs, or anything that changes services.

5. **Write a clean skill**

Create:

```text
~/.config/opencode/skills/<slug>/SKILL.md
```

Frontmatter must include:

```yaml
---
name: <slug>
description: One sentence that says when to use this skill.
---
```

Put exact commands in the body. If a one-liner would be brittle, add a small helper script next to `SKILL.md` and `chmod +x` it.

6. **Test the skill**

Run the helper or the documented command once. Fix failures before telling the user it is ready.

7. **Use it immediately**

Complete the original request with the new skill. Tell the user the skill name and where it lives.

## Rules

- Prefer existing skills such as `web-search`, `browser-automation`, `model-manager`, and `dgx-system-ops`.
- Do not invent fake tools or print raw JSON tool calls.
- Keep skills short, local, and reversible.
