/**
 * test/llm.test.js
 * Unit tests for the Gemini → OpenAI message/tool translation used by the
 * multi-provider adapter. These are pure functions (no network, no keys).
 */
const { test } = require('node:test')
const assert = require('node:assert')
const { geminiToOpenAiMessages, geminiToolsToOpenAi } = require('../core/llm')

test('converts plain text user/model turns', () => {
  const msgs = geminiToOpenAiMessages([
    { role: 'user', parts: [{ text: 'hi' }] },
    { role: 'model', parts: [{ text: 'hello' }] }
  ])
  assert.deepStrictEqual(msgs, [
    { role: 'user', content: 'hi' },
    { role: 'assistant', content: 'hello' }
  ])
})

test('joins multi-part text into one content string', () => {
  const msgs = geminiToOpenAiMessages([
    { role: 'user', parts: [{ text: 'a' }, { text: 'b' }] }
  ])
  assert.strictEqual(msgs[0].content, 'a\nb')
})

test('correlates function calls with their responses by position', () => {
  const msgs = geminiToOpenAiMessages([
    { role: 'model', parts: [
      { functionCall: { name: 'get_weather', args: { city: 'Delhi' } } },
      { functionCall: { name: 'set_timer', args: { minutes: 5 } } }
    ] },
    { role: 'user', parts: [
      { functionResponse: { name: 'get_weather', response: { ok: true } } },
      { functionResponse: { name: 'set_timer', response: { ok: true } } }
    ] }
  ])
  assert.strictEqual(msgs[0].role, 'assistant')
  assert.strictEqual(msgs[0].tool_calls.length, 2)
  assert.strictEqual(msgs[0].tool_calls[0].id, 'call_0')
  assert.strictEqual(msgs[0].tool_calls[1].id, 'call_1')
  assert.strictEqual(JSON.parse(msgs[0].tool_calls[0].function.arguments).city, 'Delhi')

  assert.strictEqual(msgs[1].role, 'tool')
  assert.strictEqual(msgs[1].tool_call_id, 'call_0')
  assert.strictEqual(msgs[2].role, 'tool')
  assert.strictEqual(msgs[2].tool_call_id, 'call_1')
})

test('tool-call ids keep incrementing across multiple rounds', () => {
  const msgs = geminiToOpenAiMessages([
    { role: 'model', parts: [{ functionCall: { name: 'a', args: {} } }] },
    { role: 'user', parts: [{ functionResponse: { name: 'a', response: {} } }] },
    { role: 'model', parts: [{ functionCall: { name: 'b', args: {} } }] },
    { role: 'user', parts: [{ functionResponse: { name: 'b', response: {} } }] }
  ])
  assert.strictEqual(msgs[0].tool_calls[0].id, 'call_0')
  assert.strictEqual(msgs[1].tool_call_id, 'call_0')
  assert.strictEqual(msgs[2].tool_calls[0].id, 'call_1')
  assert.strictEqual(msgs[3].tool_call_id, 'call_1')
})

test('converts Gemini tool declarations to OpenAI function schema', () => {
  const tools = geminiToolsToOpenAi([
    {
      name: 'get_weather',
      description: 'Fetch weather',
      parameters: {
        type: 'OBJECT',
        properties: {
          city: { type: 'STRING', description: 'City name' },
          level: { type: 'NUMBER' }
        },
        required: ['city']
      }
    }
  ])
  assert.strictEqual(tools.length, 1)
  assert.strictEqual(tools[0].type, 'function')
  assert.strictEqual(tools[0].function.name, 'get_weather')
  assert.strictEqual(tools[0].function.parameters.type, 'object')
  assert.strictEqual(tools[0].function.parameters.properties.city.type, 'string')
  assert.strictEqual(tools[0].function.parameters.properties.level.type, 'number')
  assert.deepStrictEqual(tools[0].function.parameters.required, ['city'])
})

test('empty/missing parameters degrade to an empty object schema', () => {
  const tools = geminiToolsToOpenAi([{ name: 'no_args', description: 'x' }])
  assert.deepStrictEqual(tools[0].function.parameters, { type: 'object', properties: {}, required: [] })
})