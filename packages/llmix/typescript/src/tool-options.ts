import type { SharedV4ProviderOptions as ProviderOptions } from "@ai-sdk/provider";
import type { ToolSet } from "ai";

type RecordValue = Record<string, unknown>;
type Choice = "auto" | "none" | "required" | { type: "tool"; toolName: string };
type NativeFactory = (options: RecordValue) => unknown;
export type NativeFactories = Partial<Record<"web_search" | "file_search" | "code_interpreter" | "mcp", NativeFactory>>;
const record = (v: unknown): v is RecordValue => typeof v === "object" && v !== null && !Array.isArray(v);
const nonempty = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;

/** Translate only fields with an explicit SDK equivalent. Never drop unknown policy fields. */
function rename(value: RecordValue, fields: Record<string, string>, context: string): RecordValue {
  const result: RecordValue = {};
  for (const [key, item] of Object.entries(value)) {
    if (!Object.hasOwn(fields, key)) throw new TypeError(`Unsupported ${context} field: ${key}`);
    result[fields[key]!] = item;
  }
  return result;
}
function object(value: unknown, context: string): RecordValue {
  if (!record(value)) throw new TypeError(`${context} must be an object`);
  return value;
}
function strings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(nonempty);
}
function optionalBool(v: unknown, name: string) { if (v !== undefined && typeof v !== "boolean") throw new TypeError(`${name} must be boolean`); }
function optionalStrings(v: unknown, name: string) { if (v !== undefined && !strings(v)) throw new TypeError(`${name} must be a string array`); }
function optionalString(v: unknown, name: string) { if (v !== undefined && !nonempty(v)) throw new TypeError(`${name} must be a nonempty string`); }
function nativeOptions(type: string, raw: RecordValue): RecordValue {
  switch (type) {
    case "web_search": {
      const opts = rename(raw, { search_context_size: "searchContextSize", user_location: "userLocation",
        external_web_access: "externalWebAccess", filters: "filters" }, type);
      if (opts['filters'] !== undefined) opts['filters'] = rename(object(opts['filters'], "filters"),
        { allowed_domains: "allowedDomains", blocked_domains: "blockedDomains" }, "web_search filters");
      optionalBool(opts['externalWebAccess'], "external_web_access");
      if (opts['searchContextSize'] !== undefined && opts['searchContextSize'] !== "low" && opts['searchContextSize'] !== "medium" && opts['searchContextSize'] !== "high") throw new TypeError("Invalid search_context_size");
      if (opts['filters'] !== undefined) {
        const filters = object(opts['filters'], "filters");
        optionalStrings(filters['allowedDomains'], "allowed_domains"); optionalStrings(filters['blockedDomains'], "blocked_domains");
      }
      if (opts['userLocation'] !== undefined) {
        const location = rename(object(opts['userLocation'], "user_location"), { type: "type", country: "country", city: "city", region: "region", timezone: "timezone" }, "user_location");
        if (location['type'] !== "approximate") throw new TypeError("Unsupported user_location type");
        for (const key of ["country", "city", "region", "timezone"]) optionalString(location[key], key);
        opts['userLocation'] = location;
      }
      return opts;
    }
    case "file_search": {
      const opts = rename(raw, { vector_store_ids: "vectorStoreIds", max_num_results: "maxNumResults",
        filters: "filters", ranking_options: "ranking" }, type);
      if (!strings(opts['vectorStoreIds']) || opts['vectorStoreIds'].length === 0) throw new TypeError("file_search requires vector_store_ids");
      if (opts['ranking'] !== undefined) opts['ranking'] = rename(object(opts['ranking'], "ranking_options"),
        { ranker: "ranker", score_threshold: "scoreThreshold" }, "file_search ranking");
      if (opts['maxNumResults'] !== undefined && (typeof opts['maxNumResults'] !== "number" || !Number.isSafeInteger(opts['maxNumResults']) || opts['maxNumResults'] <= 0)) throw new TypeError("Invalid max_num_results");
      if (opts['filters'] !== undefined) object(opts['filters'], "file_search filters");
      if (opts['ranking'] !== undefined) {
        const ranking = object(opts['ranking'], "ranking_options");
        optionalString(ranking['ranker'], "ranker");
        const score = ranking['scoreThreshold'];
        if (score !== undefined && (typeof score !== "number" || !Number.isFinite(score) || score < 0 || score > 1)) throw new TypeError("Invalid score_threshold");
      }
      return opts;
    }
    case "code_interpreter": {
      const opts = rename(raw, { container: "container" }, type);
      if (record(opts['container'])) {
        const { type: mode, ...settings } = opts['container'];
        if (mode !== "auto") throw new TypeError("Unsupported code_interpreter container type");
        // Locked OpenAI SDK drops memory_limit. Fail closed instead of silently discarding it.
        const container = rename(settings, { file_ids: "fileIds" }, "code_interpreter container");
        optionalStrings(container['fileIds'], "file_ids");
        opts['container'] = container;
      } else if (opts['container'] !== undefined && !nonempty(opts['container'])) {
        throw new TypeError("Invalid code_interpreter container");
      }
      return opts;
    }
    case "mcp": throw new TypeError("Unsupported mcp: approval round-trip is not qualified");
    default: throw new TypeError(`Unsupported built-in tool: ${type}`);
  }
}

export function resolveTools(raw: unknown, schema: (value: RecordValue) => unknown,
  factories: NativeFactories = {}): ToolSet | undefined {
  if (raw === undefined) return undefined;
  if (record(raw)) {
    for (const [name, value] of Object.entries(raw)) {
      if (!nonempty(name) || !record(value)) throw new TypeError("Invalid native SDK tool map entry");
      // Provider-defined MCP tools must not bypass the wire-array approval hold.
      if (/mcp/i.test(name) || (typeof value['id'] === "string" && /mcp/i.test(value['id']))) {
        throw new TypeError("Unsupported mcp: approval round-trip is not qualified");
      }
      const providerTool = value['type'] === "provider" || value['type'] === "provider-defined";
      if (providerTool ? !nonempty(value['id']) : value['inputSchema'] == null)
        throw new TypeError("Invalid native SDK tool definition: missing schema or provider ID");
    }
    return raw as ToolSet; // existing SDK function/schema contract; no claim of sandboxing trusted code
  }
  if (!Array.isArray(raw)) throw new TypeError("tools must be an SDK map or an array");
  const result: RecordValue = Object.create(null);
  for (const entry of raw) {
    const { type, ...fields } = object(entry, "tool");
    if (!nonempty(type)) throw new TypeError("tool type is required");
    let name: string;
    let definition: unknown;
    if (type === "function") {
      const fn = Object.hasOwn(fields, "function") ? object(fields['function'], "function tool") : fields;
      if (fn !== fields && Object.keys(fields).length !== 1) throw new TypeError("Unexpected function tool fields");
      const args = rename(fn, { name: "name", description: "description", parameters: "inputSchema", strict: "strict" }, "function tool");
      if (!nonempty(args['name'])) throw new TypeError("function tool name is required");
      if (args['description'] !== undefined && typeof args['description'] !== "string") throw new TypeError("description must be a string");
      optionalBool(args['strict'], "strict");
      name = args['name'];
      const { name: _name, inputSchema, ...options } = args;
      // Do not install an execute callback; preserve caller-side tool execution.
      definition = { ...options, inputSchema: schema(object(inputSchema === undefined ? { type: "object", properties: {} } : inputSchema, "function parameters")) };
    } else {
      if (!Object.hasOwn(factories, type)) throw new TypeError(`Unsupported built-in tool on this provider: ${type}`);
      const factory = factories[type as keyof NativeFactories];
      if (!factory) throw new TypeError(`Unavailable built-in tool: ${type}`);
      name = type;
      definition = factory(nativeOptions(type, fields));
    }
    if (Object.hasOwn(result, name)) throw new TypeError(`Duplicate tool name: ${name}`);
    result[name] = definition;
  }
  return result as ToolSet;
}

export function resolveToolChoice(raw: unknown, tools?: ToolSet): Choice | undefined {
  if (raw === undefined) return undefined;
  if (raw === "auto" || raw === "none" || raw === "required") {
    if (raw === "required" && (!tools || Object.keys(tools).length === 0)) throw new TypeError("required tool choice needs tools");
    return raw;
  }
  const value = object(raw, "tool_choice");
  let name: unknown;
  if (value['type'] === "function") {
    if (Object.hasOwn(value, "function")) {
      const args = rename(value, { type: "type", function: "function" }, "tool_choice");
      name = rename(object(args['function'], "tool_choice function"), { name: "name" }, "tool_choice function")['name'];
    } else name = rename(value, { type: "type", name: "name" }, "tool_choice")['name'];
  } else if (value['type'] === "tool") {
    name = rename(value, { type: "type", toolName: "toolName" }, "tool_choice")['toolName'];
  } else if (typeof value['type'] === "string" && ["web_search", "file_search", "code_interpreter", "mcp"].includes(value['type'])) {
    name = rename(value, { type: "type" }, "tool_choice")['type'];
  }
  if (!nonempty(name) || !tools || !Object.hasOwn(tools, name)) throw new TypeError("Unsupported or unknown forced tool_choice");
  return { type: "tool", toolName: name };
}

export function resolveParallelOptions(provider: string, raw: unknown, options?: ProviderOptions): ProviderOptions | undefined {
  if (raw === undefined) return options;
  if (typeof raw !== "boolean") throw new TypeError("parallel_tool_calls must be boolean");
  if (provider === "openai" && options?.['openai']?.['parallelToolCalls'] !== undefined && options['openai']['parallelToolCalls'] !== raw) throw new TypeError("Conflicting parallel_tool_calls policy");
  if (provider === "anthropic" && options?.['anthropic']?.['disableParallelToolUse'] !== undefined && options['anthropic']['disableParallelToolUse'] !== !raw) throw new TypeError("Conflicting parallel_tool_calls policy");
  if (provider === "openai") return { ...options, openai: { ...options?.['openai'], parallelToolCalls: raw } };
  if (provider === "anthropic") return { ...options, anthropic: { ...options?.['anthropic'], disableParallelToolUse: !raw } };
  // Do not guess whether compatible endpoints honor the setting.
  throw new TypeError(`parallel_tool_calls is not supported on the AI SDK path for ${provider}`);
}

// Shared conservative classifier. This is not a sandbox for arbitrary native tools
// or third-party transforms; callers must mark otherwise-hidden effects explicitly.
const policyKey = /tool|mcp|function.?call|plugins|grounding|web.?search|file.?search|code.?interpreter/i;
export function containsToolPolicy(value: unknown, seen = new WeakSet<object>()): boolean {
  if (!value || typeof value !== "object" || seen.has(value)) return false;
  seen.add(value);
  for (const [key, item] of Object.entries(value)) {
    if (item === undefined) continue;
    if (policyKey.test(key) || (key === "structuredOutputMode" && item === "jsonTool")) return true;
    if (containsToolPolicy(item, seen)) return true;
  }
  return false;
}
export function isToolScoped(kwargs: RecordValue, providerOptions?: unknown, messages?: unknown): boolean {
  if (kwargs['llmixToolScoped'] === true) return true;
  if (containsToolPolicy(kwargs) || containsToolPolicy(providerOptions)) return true;
  if (Array.isArray(messages)) return messages.some(message => record(message) &&
    (message['role'] === "tool" || (Array.isArray(message['content']) && message['content'].some(part =>
      record(part) && typeof part['type'] === "string" && /^(tool-|dynamic-tool)/.test(part['type'])))));
  return false;
}
export function validatePolicyChannels(kwargs: RecordValue): void {
  // These alternate channels were not implemented as tool-policy inputs.
  // Fail explicitly rather than let a caller believe the policy was forwarded.
  for (const key of ["providerOptions", "provider_options", "extra_body"]) {
    if (containsToolPolicy(kwargs[key])) throw new TypeError(`Unsupported tool policy in ${key}; use explicit tool inputs or config.providerOptions`);
  }
  if (kwargs['parallel_tool_calls'] !== undefined && typeof kwargs['parallel_tool_calls'] !== "boolean")
    throw new TypeError("parallel_tool_calls must be boolean");
}
export function validateOpenRouterPolicy(kwargs: RecordValue): unknown {
  validatePolicyChannels(kwargs);
  const raw = kwargs['tools'];
  if (raw !== undefined && (!Array.isArray(raw) || raw.some(t => !record(t) || t['type'] !== "function" || !record(t['function']))))
    throw new TypeError("OpenRouter tool policy requires Chat Completions function tool arrays");
  const tools = resolveTools(raw, schema => schema);
  const choice = resolveToolChoice(kwargs['tool_choice'], tools);
  return typeof choice === "object" ? { type: "function", function: { name: choice.toolName } } : choice;
}
