// FIX-065's growth forms (FIX-154 moved them here from test/never-list.test.js so that two files, each with half of
// them, keep within Node 22's per-file test time; test/never-list-growth-parts.test.js checks that each runs once).
/** The ways a listed name split in two reaches a table argument through a variable that grows (FIX-065). */
const GROWTH = {
  "an earlier value and `+=` of an unknown part": (head) => `var t = '${head}';\nt += kind;\n`,
  "an unknown start and `+=` of a known suffix": (head, tail) => `var t = kind;\nt += '${tail}';\n`,
  "`+=` alone, with no first value": (head, tail) => `var t;\nt += '${tail}';\n`,
  "a known suffix added in two steps": (head, tail) => `var t = kind;\nt += '${tail.slice(0, 1)}';\nt += '${tail.slice(1)}';\n`,
  "a prepend of an unknown part": (head, tail) => `var t = '${tail}';\nt = kind + t;\n`,
  "a prepend of a known part": (head) => `var t = kind;\nt = '${head}' + t;\n`,
  "a template that grows with an unknown part": (head) => `var t = '${head}';\nt = \`\${t}\${kind}\`;\n`,
  "a template that grows with a known suffix": (head, tail) => `var t = kind;\nt = \`\${t}${tail}\`;\n`,
  "a template that grows with a known prefix": (head) => `var t = kind;\nt = \`${head}\${t}\`;\n`,
  "parts that are all known": (head, tail) => `var t = '${head}';\nt += '${tail}';\n`,
  "a growing variable given to another": (head, tail) => `var u = kind;\nu += '${tail}';\nvar t = u;\n`,
  "two variables that grow into one another": (head, tail) => `var t = '${head}';\nvar u = t + kind;\nt = u + '${tail}';\n`,
  "a growth in parentheses": (head, tail) => `var u = kind;\nvar t = (u += '${tail}');\n`,
  "a start computed from a literal": (head, tail) => `var t = ''.concat(kind);\nt += '${tail}';\n`,
  "a suffix beside a computed part": (head, tail) => `var t = '${head}';\nt += '${tail.slice(0, 1)}'.toLowerCase() + kind;\n`,
  "a growth behind a comparison": (head) => `var t = a == b ? '${head}' : 'x_kg';\nt += kind;\n`,
  "a suffix chosen by a comparison": (head, tail) => `var t = '${head}';\nt += 'a' > b ? '${tail}' : 'x_kg';\n`,
  "a variable in parentheses": (head, tail) => `var t = kind;\n(t) += '${tail}';\n`,
  "a variable a nested pattern writes": (head, tail) => `var t = 'x_kg';\n[[t]] = list;\nt += '${tail}';\n`,
  "a pattern's default value": (head) => `var { t = '${head}' } = o;\nt += kind;\n`,
  "a variable named in letters outside ASCII": (head, tail) => `var т = kind;\nт += '${tail}';\nvar t = т;\n`,
  "a variable named like a keyword of later ECMAScript": (head) => `var of = '${head}' + kind;\nvar t = of;\n`,
  "lines without semicolons": (head, tail) => `var t = kind\nvar u = 1\nt += '${tail}'\n`,
  "a growth in one branch": (head, tail) => `var t = kind;\nt = flag ? t + '${tail}' : t;\n`,
  "a variable set outside the script": (head, tail) => `t = t + '${tail}';\n`,
  "a variable set outside the script, with a value here too": (head, tail) => `if (!t) t = 'x_kg';\nt = t + '${tail}';\n`,
  "a variable set outside the script, declared only in another function": (head, tail) => `function f() { var t = 'x_kg'; }\nt = t + '${tail}';\n`,
  "a variable set outside the script, declared only in a block": (head) => `{ let t = 'x_kg'; }\nt = '${head}' + t;\n`,
  "a variable set outside the script, with a first value in a branch": (head, tail) => `if (c)\n  t = 'x_kg';\nelse\n  t = 'x_b';\nt = t + '${tail}';\n`,
  "a variable read before its one value": (head, tail) => `t = u;\nu = 'x_kg';\nt = t + '${tail}';\n`,
  "two variables set outside the script": (head, tail) => `t = u + '${tail.slice(1)}';\nu = t + '${tail.slice(0, 1)}';\nt = u + '${tail.slice(1)}';\n`,
  "a member of a `with` block's object": (head, tail) => `var t = 'x_kg';\nwith (o) {\n  t = t + '${tail}';\n}\n`,
  "a pattern with no space before it": (head, tail) => `var{t}=o;if(c)t='x_kg';t=t+'${tail}';\n`,
  "a pattern with no space after `if (…)`": (head, tail) => `var t='x_kg';if(c)[t]=o;t+='${tail}';\n`,
  "a parameter of a method named like a statement": (head, tail) => `var t;\n({ each(t) { if (!t) t = 'x_kg'; u = t + '${tail}'; } });\nt = u;\n`,
  "a line that ends in `++`": (head) => `var t = '${head}' + k + i++\nvar u = 1\n`,
  "a part after `i++ +`": (head, tail) => `var t = i+++'${tail}';\n`,
  "a line before `++i`": (head, tail) => `var t = kind\n++i\nt += '${tail}'\n`,
  "a line that ends in `in`": (head) => `var t = k in\n o ? '${head}' + kind : 'x_kg';\n`,
  "a branch after `?.5`": (head) => `var t = k?.5:'${head}';\nt += kind;\n`,
  "a variable in two pairs of parentheses": (head, tail) => `var t = kind;\n( (t) ) += '${tail}';\n`,
};

/** The forms of `GROWTH` that part `part` of `parts` runs: every `parts`-th one, from the `part`-th. */
const growthPart = (part, parts) => Object.entries(GROWTH).filter((_, i) => i % parts === part - 1);

export { GROWTH, growthPart };
