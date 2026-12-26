export interface SkillFrontmatter {
  name?: string;
  description?: string;
  body: string;
}

export function parseFrontmatter(source: string): SkillFrontmatter {
  const text = source.replace(/^\uFEFF/, "");
  if (!text.startsWith("---")) {
    return { body: text };
  }
  const end = text.indexOf("\n---", 3);
  if (end < 0) return { body: text };
  const raw = text.slice(3, end).trim();
  const body = text.slice(end + 4).replace(/^\s*\n/, "");
  const fields: Record<string, string> = {};
  for (const line of raw.split("\n")) {
    const match = line.match(/^([A-Za-z0-9_/-]+):\s*(.*)$/);
    if (!match) continue;
    fields[match[1]] = match[2].replace(/^["']|["']$/g, "").trim();
  }
  return {
    name: fields.name,
    description: fields.description,
    body,
  };
}

export function skillIdFromRelative(relativePath: string): string {
  const normalized = relativePath.replace(/\\/g, "/");
  if (normalized.endsWith("/SKILL.md") || normalized === "SKILL.md") {
    const parts = normalized.split("/").filter(Boolean);
    return parts.length >= 2 ? parts[parts.length - 2] : "skill";
  }
  const base = normalized.split("/").pop() ?? normalized;
  return base.replace(/\.md$/i, "");
}
