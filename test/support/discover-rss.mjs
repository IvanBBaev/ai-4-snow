// Runs one discover through a fake executor with a large dictionary, in its own process so its
// peak RSS is its own, and prints {ok, counts, maxRssMb, baselineRssMb} as one JSON line (B-308).
//   node test/support/discover-rss.mjs <home> <fields>
import { discover } from "../../build/knowledge/discover.js";
import { DATASETS } from "../../build/knowledge/extract.js";
import { fakeSysId, pageRequest } from "./knowledge.mjs";

const [home, fieldsArg] = process.argv.slice(2);
const peakMb = () => Math.round(process.resourceUsage().maxRSS / 1024);
const FIELDS = Number(fieldsArg);
const TABLES = 3_000;
const INFO = { instanceName: "big1", build: "glide-big", war: "", timeZone: "UTC", dateFormat: "", timeFormat: "", discoveredBy: "admin" };

// Rows are made on demand, page by page, so only the code under test holds rows in memory. A
// row is a fresh array, as a parsed answer would be; its strings come from small pools so the
// fake's own garbage stays small next to what is measured.
const tableName = (i) => (i === 0 ? "sys_user" : i === 1 ? "task" : `u_table_${i}`);
const TABLE_NAMES = Array.from({ length: TABLES }, (_, i) => tableName(i));
const FIELD_NAMES = Array.from({ length: 1_000 }, (_, i) => [`u_field_${i}`, `Field ${i} label`]);
const ROWS = {
  tables: { count: TABLES, row: (i) => [`t${i}`, TABLE_NAMES[i], `Table ${i}`, i > 1 ? "t1" : "", "global", "0"] },
  fields: {
    count: FIELDS,
    row: (i) => {
      const [name, label] = FIELD_NAMES[i % FIELD_NAMES.length];
      return [
        TABLE_NAMES[i % TABLES],
        name,
        label,
        i % 7 ? "string" : "reference",
        i % 7 ? "" : "sys_user",
        "40",
        "0",
        "0",
        "1",
        "0",
        "global",
        "",
        "simple",
        "",
        "",
        "",
        fakeSysId(i),
      ];
    },
  },
};

function page(script) {
  const { table, after, size } = pageRequest(script);
  const spec = DATASETS.find((d) => d.table === table);
  const source = ROWS[spec.file];
  if (!source) return spec.optional ? { missing: true, rows: [] } : { rows: [], first: "", last: "", count: 0 };
  const start = after ? parseInt(after, 16) + 1 : 0;
  const end = Math.min(source.count, start + size);
  const rows = [];
  for (let i = start; i < end; i++) rows.push(source.row(i));
  const ids = rows.length ? { first: fakeSysId(start), last: fakeSysId(end - 1) } : { first: "", last: "" };
  return { rows, ...ids, ...(after ? {} : { count: source.count }) };
}

const executor = {
  formFields: [],
  async exec(script) {
    return { ok: true, ran: "yes", result: script.includes("glide.sys.default.tz") ? INFO : page(script), logs: [] };
  },
};
// The peak so far: Node's own footprint, the modules and the fake's pools, before any page is read.
const baselineRssMb = peakMb();
const profile = { name: "big", baseUrl: "https://big1.service-now.com", user: "admin", password: "pw", protected: false, file: "" };
const result = await discover(profile, { home, session: async (work) => ({ ok: true, value: await work(executor) }) });
console.log(JSON.stringify({ ok: result.ok, message: result.message, counts: result.ok ? result.meta.counts : undefined, maxRssMb: peakMb(), baselineRssMb }));
