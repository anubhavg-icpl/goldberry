/**
 * openapi-diff.mjs — breaking-change diff of the API contract: Swagger 2.0 and
 * OpenAPI 3.x, local $ref resolution, JSON natively; YAML only through the
 * project's own `yaml` package (never a dependency of goldberry).
 *
 *   discoverSpec(root)                      the project's spec file, or null
 *   loadSpec(root, source, { text })        { doc } | { unsupported: reason }
 *   diffSpecs(baseline, candidate)          finding descriptors, see RULES
 *   runOpenApi(root, settings, { base, failOn })   the `openapi` check result
 */
import fs from "node:fs";
import path from "node:path";
import { ConfigError, failingAt, finding, git } from "./common.mjs";

const HTTP_METHODS = new Set(["get", "put", "post", "delete", "options", "head", "patch", "trace"]);
const JSON_MEDIA = /^application\/[\w.+-]*\+json$/;
const toPosix = (p) => p.split(path.sep).join("/");

const FIXES = {
  removed: "restore it, or keep it deprecated until every consumer has migrated; a breaking change needs a new API version",
  required: "make it optional with a documented default; a new required input needs a new API version",
  "param.type-changed": "restore the type; add a new parameter for the new type",
  "param.enum-narrowed": "keep accepting every value the baseline accepted; drop values only after consumers migrate",
  "request.field-removed": "restore the field (accept and ignore it) until consumers stop sending it",
  "request.field.type-changed": "restore the type, or accept both types (oneOf) during the migration",
  "response.field.removed": "restore the field, or deprecate it first and remove it in the next API version",
  "response.field.type-changed": "restore the type; add a new field for the new type and deprecate the old one",
  info: "review the change; nothing to do when it is intended",
};
const fixFor = (rule, severity) =>
  severity === "info" ? FIXES.info : FIXES[rule] ?? FIXES[rule.replace(/^openapi\./, "")] ?? (rule.endsWith("-removed") ? FIXES.removed : FIXES.required);

/** Every rule with its severity: breaking rules are errors, everything else is information. */
export const RULES = {
  "openapi.path.removed": "error",
  "openapi.method.removed": "error",
  "openapi.response.removed": "error",
  "openapi.param.added-required": "error",
  "openapi.param.became-required": "error",
  "openapi.param.type-changed": "error",
  "openapi.param.enum-narrowed": "error",
  "openapi.request.field-removed": "error",
  "openapi.request.field.became-required": "error",
  "openapi.request.field.type-changed": "error",
  "openapi.request.field.enum-narrowed": "error",
  "openapi.response.field.removed": "error",
  "openapi.response.field.type-changed": "error",
  "openapi.path.added": "info",
  "openapi.method.added": "info",
  "openapi.param.added-optional": "info",
  "openapi.param.removed": "info",
  "openapi.param.enum-extended": "info",
  "openapi.response.added": "info",
  "openapi.response.removed-non-2xx": "info",
  "openapi.request.field.added": "info",
  "openapi.request.field.enum-extended": "info",
  "openapi.response.field.added": "info",
  "openapi.response.field.enum-changed": "info",
  "openapi.description.changed": "info",
  "openapi.ref-external": "info",
};

// --- loading -------------------------------------------------------------------

const isFile = (root, rel) => fs.existsSync(path.join(root, rel)) && fs.statSync(path.join(root, rel)).isFile();

/** The project's OpenAPI document: openapi.json|yaml|yml, swagger.json, openapi/*.{json,yaml,yml}, docs/openapi*.{json,yaml,yml}. */
export function discoverSpec(root) {
  for (const rel of ["openapi.json", "openapi.yaml", "openapi.yml", "swagger.json"]) if (isFile(root, rel)) return rel;
  const inDir = (dir, test) => {
    const full = path.join(root, dir);
    if (!fs.existsSync(full) || !fs.statSync(full).isDirectory()) return null;
    const hit = fs
      .readdirSync(full)
      .filter((name) => test(name) && isFile(root, `${dir}/${name}`))
      .sort()[0];
    return hit ? `${dir}/${hit}` : null;
  };
  for (const ext of ["json", "yaml", "yml"]) {
    const hit = inDir("openapi", (name) => name.endsWith(`.${ext}`)) ?? inDir("docs", (name) => new RegExp(`^openapi[^/]*\\.${ext}$`).test(name));
    if (hit) return hit;
  }
  return null;
}

const YAML_SCRIPT = `
const fs = require("node:fs");
const path = require("node:path");
const { createRequire } = require("node:module");
const parse = createRequire(path.resolve("package.json"))("yaml").parse;
process.stdout.write(JSON.stringify(parse(fs.readFileSync(0, "utf8"))));
`;

/** Parses YAML with the project's own `yaml` package (`<root>/node_modules/yaml`) in a child process. */
export function parseYaml(root, text) {
  if (!fs.existsSync(path.join(root, "node_modules", "yaml"))) return { unsupported: "YAML needs the project's own yaml package (npm i -D yaml); none is installed under node_modules" };
  const child = spawnSync(process.execPath, ["-e", YAML_SCRIPT], { cwd: root, input: text, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  if (child.status !== 0) {
    throw new ConfigError(`YAML spec could not be parsed with the project's yaml package: ${(child.stderr || "").trim().split("\n").slice(-3).join(" ")}`);
  }
  return { doc: JSON.parse(child.stdout) };
}

const looksLikeYaml = (text, file) => /\.(ya?ml)$/i.test(file) || /^\s*(openapi|swagger)\s*:/m.test(text);

/** Parses a spec text: JSON first, then YAML (project `yaml` package). Throws ConfigError on invalid JSON. */
export function parseSpecText(root, text, file) {
  try {
    return { doc: JSON.parse(text) };
  } catch (jsonError) {
    if (!looksLikeYaml(text, file)) {
      throw new ConfigError(`${file} is not valid JSON: ${jsonError.message}`);
    }
    return parseYaml(root, text);
  }
}

/**
 * loadSpec(root, source, { text }) -> { doc } | { unsupported: reason }.
 * `source` is a project-relative path; `text` is the content (given when it comes from git).
 */
export function loadSpec(root, source, { text } = {}) {
  const content = text ?? fs.readFileSync(path.join(root, source), "utf8");
  const parsed = parseSpecText(root, content, source);
  if (parsed.unsupported !== undefined) return parsed;
  const doc = parsed.doc;
  if (doc === null || typeof doc !== "object" || Array.isArray(doc)) throw new ConfigError(`${source} is not an API document (expected an object)`);
  if (doc.swagger === undefined && doc.openapi === undefined) throw new ConfigError(`${source} has neither "openapi" nor "swagger" — not an API document`);
  return { doc };
}

// --- $ref ----------------------------------------------------------------------

const decodePointer = (token) => token.replace(/~1/g, "/").replace(/~0/g, "~");

/** Follows local `$ref` chains (`#/...`). External refs resolve to an empty node and are reported through `external`. */
export function resolveRef(doc, node, external) {
  let current = node;
  const seen = new Set();
  while (current && typeof current === "object" && typeof current.$ref === "string") {
    const ref = current.$ref;
    if (!ref.startsWith("#/")) {
      external?.add(ref);
      return {};
    }
    if (seen.has(ref)) return {};
    seen.add(ref);
    let target = doc;
    for (const token of ref.slice(2).split("/")) {
      target = target?.[decodePointer(token)];
    }
    if (target === undefined) throw new ConfigError(`$ref "${ref}" does not resolve in the document`);
    current = target;
  }
  return current ?? {};
}

// --- normalisation ----------------------------------------------------------------

const asList = (value) => (Array.isArray(value) ? value : value ? [value] : []);
const typeOf = (schema) => {
  if (schema.type !== undefined) return asList(schema.type);
  if (schema.properties || schema.additionalProperties) return ["object"];
  if (schema.items) return ["array"];
  return [];
};
/** Type names of a schema, arrays spelled `array<item>`. */
function typesOf(schema) {
  return typeOf(schema).map((type) => {
    const items = schema.items ? typeOf(schema.items)[0] : undefined;
    return type === "array" && items ? `array<${items}>` : type;
  });
}
const enumOf = (schema) => (Array.isArray(schema.enum) ? new Set(schema.enum.map((v) => JSON.stringify(v) ?? String(v))) : null);

function parametersOf(doc, raw, external) {
  const merged = new Map();
  for (const item of asList(raw)) {
    const p = resolveRef(doc, item, external);
    if (!p || typeof p !== "object" || !p.name || !p.in) continue;
    if (p.in === "body" || p.in === "formData") continue;
    const schema = p.schema ? resolveRef(doc, p.schema, external) : p;
    merged.set(`${p.in}.${p.name}`, { name: p.name, in: p.in, required: p.required === true, types: typesOf(schema), enum: enumOf(schema), description: p.description });
  }
  return [...merged.values()];
}

function mediaSchema(doc, content, external) {
  if (!content || typeof content !== "object") return null;
  const key = Object.keys(content).find((k) => k === "application/json") ?? Object.keys(content).find((k) => JSON_MEDIA.test(k)) ?? Object.keys(content)[0];
  return key ? (content[key]?.schema ?? null) : null;
}

/** The document as operations: [{ id: "GET /users", method, path, description, parameters, request, responses: [{ code, description, schema }] }]. */
export function normalizeSpec(doc, external = new Set()) {
  const v2 = doc.swagger !== undefined;
  const operations = [];
  for (const [p, item] of Object.entries(doc.paths ?? {})) {
    const itemNode = resolveRef(doc, item, external);
    for (const [method, raw] of Object.entries(itemNode)) {
      if (!HTTP_METHODS.has(method)) continue;
      const op = resolveRef(doc, raw, external);
      const requestBody = v2 ? null : resolveRef(doc, op.requestBody, external);
      const body = v2
        ? asList(op.parameters).map((param) => resolveRef(doc, param, external)).find((param) => param?.in === "body")?.schema ?? null
        : mediaSchema(doc, requestBody.content, external);
      const responses = Object.entries(op.responses ?? {}).map(([code, rawResponse]) => {
        const response = resolveRef(doc, rawResponse, external);
        return { code, description: response.description, schema: v2 ? (response.schema ?? null) : mediaSchema(doc, response.content, external) };
      });
      operations.push({
        id: `${method.toUpperCase()} ${p}`,
        method: method.toUpperCase(),
        path: p,
        description: op.description ?? op.summary,
        parameters: [...parametersOf(doc, itemNode.parameters, external), ...parametersOf(doc, op.parameters, external)].reduce((list, param) => {
          const i = list.findIndex((x) => x.in === param.in && x.name === param.name);
          if (i === -1) list.push(param);
          else list[i] = param;
          return list;
        }, []),
        request: body,
        responses,
      });
    }
  }
  return operations;
}

/**
 * The fields of a schema tree: Map pointer -> { types: Set, enum: Set|null, required }.
 * Pointers use dots and `[]` for array items (`user.roles[].name`); allOf branches merge.
 */
export function schemaFields(doc, schema, external = new Set(), prefix = "", out = new Map(), ancestors = new Set()) {
  const node = resolveRef(doc, schema, external);
  if (!node || typeof node !== "object" || ancestors.has(node)) return out;
  const path = new Set(ancestors).add(node);
  if (prefix && !out.has(prefix)) out.set(prefix, { types: new Set(typesOf(node)), enum: enumOf(node), required: false });
  for (const branch of [...asList(node.allOf), ...asList(node.oneOf), ...asList(node.anyOf)]) schemaFields(doc, branch, external, prefix, out, path);
  const properties = {};
  const required = new Set();
  const collect = (s) => {
    const n = resolveRef(doc, s, external);
    Object.assign(properties, n.properties ?? {});
    for (const name of asList(n.required)) required.add(name);
  };
  collect(node);
  for (const branch of asList(node.allOf)) collect(branch);
  for (const [name, property] of Object.entries(properties)) {
    const pointer = prefix ? `${prefix}.${name}` : name;
    const resolved = resolveRef(doc, property, external);
    out.set(pointer, { types: new Set(typesOf(resolved)), enum: enumOf(resolved), required: required.has(name) });
    schemaFields(doc, property, external, pointer, out, path);
    if (resolved.items) {
      out.set(`${pointer}[]`, { types: new Set(typesOf(resolved.items)), enum: enumOf(resolved.items), required: false });
      schemaFields(doc, resolved.items, external, `${pointer}[]`, out, path);
    }
  }
  return out;
}

// --- diff ----------------------------------------------------------------------

const show = (values) => [...values].map((v) => String(v).replace(/^"|"$/g, "")).join(", ");

function diffEnum(rulePrefix, pointer, base, cand, out) {
  if (!base.enum) return;
  if (!cand.enum || [...base.enum].some((v) => !cand.enum.has(v))) {
    out.push({ rule: `${rulePrefix}.enum-narrowed`, pointer, message: `enum narrowed (${show(base.enum)} -> ${cand.enum ? show(cand.enum) : "any value"})` });
  } else if ([...cand.enum].some((v) => !base.enum.has(v))) {
    out.push({ rule: `${rulePrefix}.enum-extended`, pointer, message: `enum extended (${show(base.enum)} -> ${show(cand.enum)})` });
  }
}

/** Request fields: the client sends them, so a narrower contract is breaking. */
function diffRequestFields(op, base, cand, out) {
  const where = "request";
  for (const [pointer, b] of base) {
    const c = cand.get(pointer);
    if (!c) {
      out.push({ rule: `openapi.${where}.field-removed`, pointer, message: `request field removed (${pointer})` });
      continue;
    }
    if (!b.required && c.required) out.push({ rule: `openapi.${where}.field.became-required`, pointer, message: `request field became required (${pointer})` });
    if ([...b.types].some((t) => !c.types.has(t))) {
      out.push({ rule: `openapi.${where}.field.type-changed`, pointer, message: `request field type changed (${pointer}: ${show(b.types) || "any"} -> ${show(c.types) || "any"})` });
    }
    diffEnum(`openapi.${where}.field`, pointer, b, c, out);
  }
  for (const [pointer, c] of cand) {
    if (base.has(pointer)) continue;
    if (c.required) out.push({ rule: `openapi.${where}.field.became-required`, pointer, message: `new required request field (${pointer})` });
    else out.push({ rule: `openapi.${where}.field.added`, pointer, message: `request field added (${pointer})` });
  }
}

/** Response fields: the client reads them, so any type change is breaking. */
function diffResponseFields(base, cand, out) {
  for (const [pointer, b] of base) {
    const c = cand.get(pointer);
    if (!c) {
      out.push({ rule: "openapi.response.field.removed", pointer, message: `response field removed (${pointer})` });
      continue;
    }
    if (b.types.size !== c.types.size || [...b.types].some((t) => !c.types.has(t))) {
      out.push({ rule: "openapi.response.field.type-changed", pointer, message: `response field type changed (${pointer}: ${show(b.types) || "any"} -> ${show(c.types) || "any"})` });
    }
    if (b.enum && c.enum && (b.enum.size !== c.enum.size || [...b.enum].some((v) => !c.enum.has(v)))) {
      out.push({ rule: "openapi.response.field.enum-changed", pointer, message: `response field enum changed (${pointer}: ${show(b.enum)} -> ${show(c.enum)})` });
    }
  }
  for (const pointer of cand.keys()) if (!base.has(pointer)) out.push({ rule: "openapi.response.field.added", pointer, message: `response field added (${pointer})` });
}

const is2xx = (code) => /^2\d\d$/.test(code) || code === "2XX" || code === "2xx";

/**
 * diffSpecs(baseline, candidate) -> [{ rule, severity, endpoint, pointer, message, fix }]
 * for every contract change between the two API documents (paths removed first).
 */
export function diffSpecs(baseline, candidate) {
  const external = new Set();
  const base = new Map(normalizeSpec(baseline, external).map((op) => [op.id, op]));
  const cand = new Map(normalizeSpec(candidate, external).map((op) => [op.id, op]));
  const out = [];
  const push = (rule, op, pointer, message) => out.push({ rule, severity: RULES[rule], endpoint: op.id, pointer, message, fix: fixFor(rule, RULES[rule]) });

  const hasPath = (ops, p) => [...ops.values()].some((op) => op.path === p);
  for (const [id, op] of base) {
    if (cand.has(id)) continue;
    const kind = hasPath(cand, op.path) ? "method" : "path";
    push(`openapi.${kind}.removed`, op, "", `${kind} removed (${id})`);
  }
  for (const [id, op] of cand) {
    if (base.has(id)) continue;
    const kind = hasPath(base, op.path) ? "method" : "path";
    push(`openapi.${kind}.added`, op, "", `${kind} added (${id})`);
  }
  for (const [id, op] of base) {
    const next = cand.get(id);
    if (!next) continue;
    if (op.description !== next.description) push("openapi.description.changed", op, "description", "operation description changed");
    const baseParams = new Map(op.parameters.map((p) => [`${p.in}.${p.name}`, p]));
    const candParams = new Map(next.parameters.map((p) => [`${p.in}.${p.name}`, p]));
    for (const [key, b] of baseParams) {
      const c = candParams.get(key);
      const pointer = `parameters[${key}]`;
      if (!c) {
        push("openapi.param.removed", op, pointer, `parameter removed (${key})`);
        continue;
      }
      if (!b.required && c.required) push("openapi.param.became-required", op, pointer, `parameter became required (${key})`);
      if (b.types.some((t) => !c.types.includes(t)) || c.types.some((t) => !b.types.includes(t))) {
        push("openapi.param.type-changed", op, pointer, `parameter type changed (${key}: ${show(b.types) || "any"} -> ${show(c.types) || "any"})`);
      }
      const enumDiff = [];
      diffEnum("openapi.param", pointer, b, c, enumDiff);
      for (const d of enumDiff) push(d.rule, op, pointer, d.message.replace("enum", "parameter enum"));
      if (b.description !== c.description) push("openapi.description.changed", op, pointer, `parameter description changed (${key})`);
    }
    for (const [key, c] of candParams) {
      if (baseParams.has(key)) continue;
      push(c.required ? "openapi.param.added-required" : "openapi.param.added-optional", op, `parameters[${key}]`, `parameter added (${key}, ${c.required ? "required" : "optional"})`);
    }
    const baseRequest = schemaFields(baseline, op.request, external);
    const candRequest = schemaFields(candidate, next.request, external);
    const requestDiff = [];
    diffRequestFields(op, baseRequest, candRequest, requestDiff);
    for (const d of requestDiff) push(d.rule, op, `requestBody.${d.pointer}`, d.message);
    const baseCodes = new Map(op.responses.map((r) => [r.code, r]));
    const candCodes = new Map(next.responses.map((r) => [r.code, r]));
    for (const [code, b] of baseCodes) {
      const c = candCodes.get(code);
      if (!c) {
        push(is2xx(code) ? "openapi.response.removed" : "openapi.response.removed-non-2xx", op, `responses[${code}]`, `${is2xx(code) ? "success response" : "response"} removed (${code})`);
        continue;
      }
      if (b.description !== c.description) push("openapi.description.changed", op, `responses[${code}]`, `response description changed (${code})`);
      const responseDiff = [];
      diffResponseFields(schemaFields(baseline, b.schema, external), schemaFields(candidate, c.schema, external), responseDiff);
      for (const d of responseDiff) push(d.rule, op, `responses[${code}].${d.pointer}`, d.message);
    }
    for (const code of candCodes.keys()) if (!baseCodes.has(code)) push("openapi.response.added", op, `responses[${code}]`, `response added (${code})`);
  }
  for (const ref of external) {
    out.push({ rule: "openapi.ref-external", severity: "info", endpoint: "", pointer: "", message: `external $ref "${ref}" was not resolved (only local refs are compared)`, fix: FIXES.info });
  }
  const rank = (f) => (f.severity === "error" ? 0 : 1);
  return out.sort((a, b) => rank(a) - rank(b) || a.endpoint.localeCompare(b.endpoint) || a.pointer.localeCompare(b.pointer));
}

// --- the check -------------------------------------------------------------------------

const toFinding = (d) => {
  const location = d.pointer ? `${d.endpoint}#${d.pointer}` : d.endpoint || "spec";
  return finding(d.rule, location, d.message, { severity: d.severity, endpoint: d.endpoint || undefined, fix: d.fix });
};

/**
 * runOpenApi(root, settings, { base, failOn }) -> { id, status, summary, reason?, findings }
 * status: pass | fail | skipped (no spec, no baseline, YAML without the project's yaml package).
 */
export function runOpenApi(root, settings, { base = null, failOn = "error" } = {}) {
  const id = "openapi";
  const skipped = (reason, findings = []) => ({ id, status: "skipped", summary: `skipped — ${reason}`, reason, findings });
  const openapi = settings.openapi ?? {};
  const candidate = openapi.candidate ?? discoverSpec(root);
  if (!candidate) return skipped("no OpenAPI document found (openapi.json, openapi/*.yaml, swagger.json, docs/openapi*); set settings.openapi.candidate");

  let baselineSource = openapi.baseline ?? null;
  let baselineText;
  if (baselineSource) {
    baselineText = fs.readFileSync(path.join(root, baselineSource), "utf8");
  } else if (base) {
    baselineSource = candidate;
    baselineText = git.fileAtRef(root, base, candidate);
    if (baselineText === null) return skipped(`candidate spec ${candidate} does not exist at ${base} (nothing to compare; a new spec cannot break anything)`);
  } else return skipped("no baseline: pass --base <ref> or set settings.openapi.baseline");

  const cand = loadSpec(root, candidate);
  if (cand.unsupported) return skipped(`candidate ${candidate} is YAML and ${cand.unsupported}`, [yamlUnsupported(candidate, cand.unsupported)]);
  if (baselineSource === candidate && !base) return skipped(`settings.openapi.baseline equals the candidate path (${candidate}): nothing to compare`);
  const baseDoc = loadSpec(root, baselineSource, { text: baselineText });
  if (baseDoc.unsupported) return skipped(`baseline ${baselineSource} is YAML and ${baseDoc.unsupported}`, [yamlUnsupported(baselineSource, baseDoc.unsupported)]);

  const descriptors = diffSpecs(baseDoc.doc, cand.doc);
  const findings = descriptors.map(toFinding);
  const breaking = findings.filter((f) => f.severity === "error").length;
  const summary = `${toPosix(candidate)} vs ${openapi.baseline ?? base}: ${breaking} breaking, ${findings.length - breaking} informational`;
  return { id, status: failingAt(findings, failOn) ? "fail" : "pass", summary, findings };
}

const yamlUnsupported = (file, reason) =>
  finding("openapi.yaml-unsupported", file, `YAML spec not compared: ${reason}`, {
    severity: "warn",
    file,
    line: 1,
    fix: "convert the spec to JSON (settings.openapi.candidate), or install the project's own yaml package (npm i -D yaml)",
  });
