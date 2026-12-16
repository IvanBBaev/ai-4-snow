// Glossary shards (reviews/08 §3.9): label → technical name, per domain and per custom
// application. Labels that several tables share across the instance, or several fields share
// on one table, are flagged: they are the main cause of "wrong table" answers. The full
// label map is never one page (`kb find` serves it). A shard over its soft target continues in
// parts (`glossary/<shard>.tables[-n]`) that name the first letters they cover.

import { byCodePoint } from "../view.js";
import type { PageInput } from "./core.js";
import { capped, ident, listPages, listPartTemplate, normalLabel, text, type EntryModel, type Shard } from "./entry-model.js";

export const GLOSSARY_TEMPLATE = "glossary@1";
export const GLOSSARY_INDEX_TEMPLATE = "glossary-index@1";
/** The templates of the parts a long list continues in. */
export const GLOSSARY_PART_TEMPLATE = listPartTemplate(GLOSSARY_TEMPLATE);
export const GLOSSARY_INDEX_PART_TEMPLATE = listPartTemplate(GLOSSARY_INDEX_TEMPLATE);

const SHARED_NAMES = 3;
const HEAD = ["| label | technical name | kind | note |", "|---|---|---|---|"];

interface Entry {
  key: string;
  row: string;
  flagged: boolean;
  letter: string;
}

function entries(model: EntryModel, shard: Shard): Entry[] {
  const { kb } = model.data;
  const out: Entry[] = [];
  const add = (label: string, name: string, kind: string, note: string, flagged: boolean): void => {
    const key = normalLabel(label);
    const first = key.charAt(0);
    out.push({
      key: `${key}\u0000${name}`,
      row: `| ${text(label, 80) || "(no label)"} | ${name} | ${kind} | ${note} |`,
      flagged,
      letter: /[a-z]/.test(first) ? first : "#",
    });
  };
  for (const name of shard.tables) {
    const t = kb.tables.get(name) ?? {};
    const others = (model.labels.get(normalLabel(t.label ?? "")) ?? []).filter((other) => other !== name);
    const notes = [
      t.parent ? `extends ${ident(t.parent)}` : "",
      others.length ? `**label shared with ${capped(others.map(ident), SHARED_NAMES)}**` : "",
    ].filter(Boolean);
    const kind = t.kind && t.kind !== "table" ? t.kind : "table";
    add(t.label ?? "", ident(name), kind, notes.join(" — "), others.length > 0);
  }
  for (const table of shard.fieldTables) {
    const fields = model.ownFields(table).filter((f) => f.field && !f.field.startsWith("sys_"));
    const byLabel = new Map<string, string[]>();
    for (const f of fields) {
      const key = normalLabel(f.label ?? "");
      if (!key) continue;
      const list = byLabel.get(key);
      if (list) list.push(f.field ?? "");
      else byLabel.set(key, [f.field ?? ""]);
    }
    for (const f of fields) {
      const same = (byLabel.get(normalLabel(f.label ?? "")) ?? []).filter((other) => other !== f.field).sort(byCodePoint);
      const notes = [f.reference ? `→${ident(f.reference)}` : "", same.length ? `**same label as ${capped(same.map(ident), SHARED_NAMES)}**` : ""].filter(
        Boolean,
      );
      add(f.label ?? "", `${ident(table)}.${ident(f.field ?? "")}`, "field", notes.join(" — "), same.length > 0);
    }
  }
  return out.sort((a, b) => byCodePoint(a.key, b.key));
}

export interface ShardPages {
  shard: Shard;
  entries: number;
  flagged: number;
  pages: PageInput[];
}

export function shardPages(model: EntryModel, shard: Shard): ShardPages {
  const list = entries(model, shard);
  const flagged = list.filter((e) => e.flagged).length;
  const id = `glossary/${shard.id}`;
  const intro = [
    `# Glossary — ${text(shard.title, 80)}`,
    "",
    `${list.length} entries (${shard.kind === "domain" ? `domains/${shard.id}` : "custom application"}); ${flagged} with a shared label (in bold).`,
  ];
  const pages = listPages({
    id,
    type: "glossary",
    template: GLOSSARY_TEMPLATE,
    source: { intro, rows: list.map((e) => e.row) },
    intro,
    heading: "## Entries",
    head: HEAD,
    rows: list.map((e) => e.row),
    rowKeys: list.map((e) => e.letter),
    partTitle: `Glossary ${shard.id}`,
  });
  return { shard, entries: list.length, flagged, pages };
}

export function glossaryIndexPages(model: EntryModel, shards: ShardPages[]): PageInput[] {
  const rows = shards.map((s) => `| ${s.shard.id} | ${s.shard.kind} | ${s.entries} | ${s.flagged} | glossary/${s.shard.id} |`);
  return listPages({
    id: "glossary/index",
    type: "glossary",
    template: GLOSSARY_INDEX_TEMPLATE,
    source: shards.map((s) => [s.shard.id, s.shard.kind, s.entries, s.flagged]),
    intro: [
      `# Glossary — ${shards.length} shards`,
      "",
      "One shard per domain and per custom application: labels to technical names, with labels that",
      `several tables or fields share flagged. Any other label: \`ai-4-snow kb find "<label>" -i ${ident(model.data.profile)}\`.`,
    ],
    heading: "## Shards",
    head: ["| shard | kind | entries | shared labels | page_id |", "|---|---|---|---|---|"],
    rows,
    partTitle: "Glossary shards",
  });
}
