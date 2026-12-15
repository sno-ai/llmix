import assert from "node:assert/strict";
import { resolveTools, resolveToolChoice, resolveParallelOptions, isToolScoped, validateOpenRouterPolicy, validatePolicyChannels, pendingApprovalIds, validateApprovalHistory, type NativeFactories } from "../src/tool-options.js";

const schema = (value: Record<string, unknown>) => ({ jsonSchema: value });
const calls: [string, Record<string, unknown>][] = [];
const factories = Object.fromEntries(["web_search", "file_search", "code_interpreter", "mcp"].map(type => [type,
  (options: Record<string, unknown>) => { calls.push([type, options]); return { type, options }; },
])) as NativeFactories;
const raw = [
  { type: "function", function: { name: "lookup", description: "lookup", parameters: { type: "object" } } },
  { type: "web_search", external_web_access: false, filters: { allowed_domains: ["example.com"] } },
  { type: "file_search", vector_store_ids: ["vs_test"], max_num_results: 2 },
  { type: "code_interpreter", container: { type: "auto", file_ids: ["file-test"] } },
];
const tools = resolveTools(raw, schema, factories)!;
assert.deepEqual(Object.keys(tools), ["lookup", "web_search", "file_search", "code_interpreter"]);
assert.deepEqual(calls, [
  ["web_search", { externalWebAccess: false, filters: { allowedDomains: ["example.com"] } }],
  ["file_search", { vectorStoreIds: ["vs_test"], maxNumResults: 2 }],
  ["code_interpreter", { container: { fileIds: ["file-test"] } }],
]);
assert.deepEqual((tools['lookup'] as unknown as Record<string, unknown>)['inputSchema'], { jsonSchema: { type: "object" } });
assert.equal((tools['lookup'] as unknown as Record<string, unknown>)['execute'], undefined);
assert.equal(resolveToolChoice("required", tools), "required");
assert.equal(resolveToolChoice("none", tools), "none");
assert.deepEqual(resolveToolChoice({ type: "function", function: { name: "lookup" } }, tools), { type: "tool", toolName: "lookup" });
assert.deepEqual(resolveToolChoice({ type: "function", name: "lookup" }, tools), { type: "tool", toolName: "lookup" });
assert.deepEqual(resolveToolChoice({ type: "web_search" }, tools), { type: "tool", toolName: "web_search" });
assert.throws(() => resolveToolChoice({ type: "function", name: "missing" }, tools), /unknown/);
assert.throws(() => resolveToolChoice("required"), /needs tools/);
assert.throws(() => resolveToolChoice({ type: "allowed_tools" }, tools), /unknown/);
assert.throws(() => resolveTools([{ type: "web_search" }], schema), /Unsupported built-in/);
assert.throws(() => resolveTools([{ type: "mcp", server_label: "test", server_url: "https://example.invalid", require_approval: { never: ["x"] } }], schema, factories), /Unsupported mcp/);
assert.throws(() => resolveTools([{ type: "file_search" }], schema, factories), /requires vector_store_ids/);
assert.throws(() => resolveTools([{ type: "web_search", unsupported_policy: true }], schema, factories), /Unsupported/);
assert.throws(() => resolveTools([{ type: "web_search" }, { type: "web_search" }], schema, factories), /Duplicate/);
assert.throws(() => resolveTools(null, schema), /map or an array/);
const original = { openai: { temperature: 0.5 }, anthropic: { speed: "fast" } };
assert.deepEqual(resolveParallelOptions("openai", false, original), { ...original, openai: { temperature: 0.5, parallelToolCalls: false } });
assert.deepEqual(resolveParallelOptions("anthropic", true, original), { ...original, anthropic: { speed: "fast", disableParallelToolUse: false } });
assert.deepEqual(resolveParallelOptions("anthropic", false), { anthropic: { disableParallelToolUse: true } });
assert.equal(resolveParallelOptions("gemini", undefined, original), original);
assert.throws(() => resolveParallelOptions("gemini", false), /not supported/);
assert.deepEqual(resolveParallelOptions("sno-gpu", true), {openai:{parallelToolCalls:true}});
assert.deepEqual(resolveParallelOptions("sno-gpu", false), {openai:{parallelToolCalls:false}});
assert.throws(() => resolveParallelOptions("openai", "false"), /must be boolean/);
const beforeReject = calls.length;
for (const bad of [
  { type: "mcp", server_label: "s", server_url: "https://example.invalid", allowed_tools: 42, headers: "bad", require_approval: "never" },
  { type: "mcp", server_label: "s", server_url: "https://example.invalid", require_approval: "never" },
  { type: "web_search", external_web_access: "false" },
  { type: "web_search", user_location: { type: "approximate", unknown_policy: true } },
  { type: "web_search", filters: { allowed_domains: 42 } },
  { type: "file_search", vector_store_ids: ["id"], max_num_results: 0 },
  { type: "code_interpreter", container: { type: "auto", file_ids: false } },
]) assert.throws(() => resolveTools([bad], schema, factories), TypeError);
assert.equal(calls.length, beforeReject, "invalid options never reach factories");
assert.throws(() => resolveTools({write:null}, schema), /Invalid native/);
assert.throws(() => resolveTools({alias:{type:'provider',id:'openai.mcp'}}, schema), /Unsupported mcp/);
const native = {lookup:{inputSchema:{type:'object'},execute:()=>{}}};
assert.equal(resolveTools(native,schema), native);
assert.throws(() => resolveParallelOptions("openai", true, {openai:{parallelToolCalls:false}}), /Conflicting/);
assert.throws(() => resolveParallelOptions("anthropic", true, {anthropic:{disableParallelToolUse:true}}), /Conflicting/);

const beforeMalformed = calls.length;

for (const invalid of [["low"], ["medium"], 42, true, null]) {
  assert.throws(() => resolveTools([
    { type: "web_search", search_context_size: invalid }
  ], schema, factories), TypeError);
}

assert.equal(calls.length, beforeMalformed);

assert.throws(
  () => resolveToolChoice({ type: ["web_search"] }, tools),
  TypeError
);

resolveTools([
  { type: "web_search", search_context_size: "low" }
], schema, factories);

assert.equal(calls.length, beforeMalformed + 1);
console.log("PASS: strict enum validation");
assert.throws(() => resolveTools([{type:"function",function:{name:"f",parameters:null}}],schema), /parameters/);
assert.ok(resolveTools([{type:"function",function:{name:"f",description:""}}],schema));
assert.throws(() => resolveTools({empty:{}},schema), /missing schema/);
assert.throws(() => resolveTools({alias:{type:"provider",id:"openai.remoteMcp"}},schema), /Unsupported mcp/);
assert.ok(isToolScoped({extra_body:{nested:{tools:[]}}}));
assert.ok(isToolScoped({}, {openai:{nested:{allowedTools:["x"]}}}));
assert.ok(isToolScoped({plugins:[{id:"web"}]}));
assert.ok(isToolScoped({llmixToolScoped:true}));
assert.equal(isToolScoped({temperature:0.5}, {openai:{reasoningEffort:"low"}}), false);
assert.throws(() => validatePolicyChannels({extra_body:{tools:[]}}), /Unsupported tool policy/);
assert.throws(() => validateOpenRouterPolicy({parallel_tool_calls:"false"}), /must be boolean/);
assert.throws(() => validateOpenRouterPolicy({tools:[{type:"mcp"}]}), /function tool arrays/);
assert.deepEqual(validateOpenRouterPolicy({tools:[raw[0]],tool_choice:{type:"tool",toolName:"lookup"}}),{type:"function",function:{name:"lookup"}});
const beforeMemoryLimit = calls.length;
assert.throws(() => resolveTools([{type:"code_interpreter",container:{type:"auto",file_ids:["file-test"],memory_limit:"1g"}}],schema,factories), /Unsupported code_interpreter container field: memory_limit/);
assert.equal(calls.length,beforeMemoryLimit,"unsupported memory limit never reaches factory");
assert.ok(resolveTools([{type:"code_interpreter",container:{type:"auto",file_ids:["file-test"]}}],schema,factories));
assert.equal(calls.length,beforeMemoryLimit+1);
console.log("PASS: CL10b unsupported memory limit rejected before factory");
console.log("PASS: CL08 validation and shared scope");

console.log("PASS: tool adapter assertions (mock factories; no SDK or network)");

const mcp = {type:"mcp", server_label:"fixture", server_url:"https://fixture.invalid/mcp", allowed_tools:["lookup"]};
const start = calls.length;
resolveTools([mcp],schema,factories);
assert.deepEqual(calls[start], ["mcp",{serverLabel:"fixture",serverUrl:"https://fixture.invalid/mcp",allowedTools:["lookup"],requireApproval:"always"}]);
resolveTools([{type:"mcp",server_label:"fixture",connector_id:"connector_fixture",allowed_tools:{read_only:true,tool_names:["lookup"]},headers:{"X-Test":"fixture"},require_approval:"always"}],schema,factories);
assert.deepEqual(calls[start+1], ["mcp",{serverLabel:"fixture",connectorId:"connector_fixture",allowedTools:{readOnly:true,toolNames:["lookup"]},headers:{"X-Test":"fixture"},requireApproval:"always"}]);
const badCount = calls.length;
for (const bad of [
 {...mcp,require_approval:"never"},{...mcp,require_approval:{never:{tool_names:["lookup"]}}},
 {...mcp,server_url:"http://fixture.invalid"},{...mcp,connector_id:"both"},{...mcp,server_label:""},
 {...mcp,headers:{x:42}},{...mcp,allowed_tools:{read_only:"true"}},{...mcp,allowed_tools:{}},
]) assert.throws(()=>resolveTools([bad],schema,factories),TypeError);
assert.equal(calls.length,badCount);
assert.throws(()=>resolveTools([mcp,mcp],schema,factories),/Duplicate/);
const approval={role:"assistant",content:[{type:"tool-call",toolCallId:"call-1",toolName:"mcp.lookup",input:{},providerExecuted:true},{type:"tool-approval-request",approvalId:"approval-1",toolCallId:"call-1"}]};
const decision=(approved:boolean,id="approval-1")=>({role:"tool",content:[{type:"tool-approval-response",approvalId:id,approved}]});
assert.deepEqual(pendingApprovalIds([approval]),["approval-1"]);
for(const choice of [true,false]) { assert.doesNotThrow(()=>validateApprovalHistory([approval,decision(choice)])); assert.deepEqual(pendingApprovalIds([approval,decision(choice)]),[]); }
assert.throws(()=>validateApprovalHistory([approval]),/explicit decisions/);
assert.throws(()=>validateApprovalHistory([approval,decision(true,"wrong")]),/match one pending/);
assert.throws(()=>validateApprovalHistory([approval,decision(false),decision(true)]),/match one pending/);
assert.throws(()=>validateApprovalHistory([decision(true)]),/match one pending/);
assert.throws(()=>validateApprovalHistory([{role:"assistant",content:[approval.content[1]]},decision(true)]),/identify one/);
assert.throws(()=>validateApprovalHistory([{role:"assistant",content:[approval.content[0],{...approval.content[1],isAutomatic:true}]},decision(true)]),/Automatic tool approval/);
console.log("PASS: CL12 MCP options and approval-history negative controls");
