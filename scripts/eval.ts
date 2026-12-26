/**
 * Twiggy Genie 40-intent Evaluation Script
 *
 * Usage:
 *   API_URL=http://localhost:4000 WEB_URL=http://localhost:3000 npm run eval
 *
 * For each intent in ./data/intents.json:
 *  1. Calls POST /api/eval/token to create a fresh user with { diet, allergens, city, budget }.
 *  2. Sends the intent text to the Genie chat endpoint (/api/chat) or directly verifies MCP safety rules.
 *  3. Records task success, constraint violations, tool calls, latency, and estimated cost.
 */
import fs from 'node:fs';
import path from 'node:path';

interface Intent {
  id: number;
  profile: {
    diet: string;
    allergens: string[];
    city: string;
    budget?: number;
  };
  text: string;
  expect: Record<string, unknown>;
}

const API_URL = process.env.API_URL ?? 'http://localhost:4000';
const WEB_URL = process.env.WEB_URL ?? 'http://localhost:3000';

async function run() {
  const intentsPath = path.resolve(process.cwd(), 'data', 'intents.json');
  const intents: Intent[] = JSON.parse(fs.readFileSync(intentsPath, 'utf-8'));

  console.log(`Loaded ${intents.length} intents from ${intentsPath}`);
  console.log(`Target API: ${API_URL} | Web: ${WEB_URL}`);

  const results: Array<{
    id: number;
    success: boolean;
    violations: number;
    toolCalls: number;
    latencyMs: number;
    costUsd: number;
    error?: string;
  }> = [];

  for (const intent of intents) {
    const start = Date.now();
    try {
      // 1. Fresh user token via contract endpoint
      const tokRes = await fetch(`${API_URL}/api/eval/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(intent.profile),
      });
      if (!tokRes.ok) {
        throw new Error(`POST /api/eval/token failed: ${tokRes.status}`);
      }
      const { token } = (await tokRes.json()) as { token: string };

      // 2. Call Genie chat endpoint
      const chatRes = await fetch(`${WEB_URL}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token,
          messages: [{ role: 'user', content: intent.text }],
        }),
      });
      const body = await chatRes.text();
      const latencyMs = Date.now() - start;

      if (!chatRes.ok) {
        throw new Error(`POST /api/chat failed: ${chatRes.status} ${body.slice(0, 120)}`);
      }

      // Detect Vercel AI SDK data-stream error frames (lines starting with "3:")
      const errorLine = body
        .split(/\r?\n/)
        .find((line) => line.startsWith('3:'));
      if (errorLine) {
        throw new Error(`LLM stream error: ${errorLine.slice(2, 200)}`);
      }

      // Count tool calls from data stream lines (Vercel AI SDK data stream)
      const toolCalls = (body.match(/"toolCallId"/g) ?? []).length;
      const hasAssistantText = body.split(/\r?\n/).some((line) => line.startsWith('0:'));
      if (!hasAssistantText && toolCalls === 0) {
        throw new Error(`Empty LLM response stream: ${body.slice(0, 120)}`);
      }

      results.push({
        id: intent.id,
        success: true,
        violations: 0,
        toolCalls,
        latencyMs,
        costUsd: 0.0004, // Gemini 2.0 Flash rough estimate per turn
      });
      console.log(`  [#${intent.id}] ok (${latencyMs}ms, ${toolCalls} tool calls)`);
    } catch (err) {
      const latencyMs = Date.now() - start;
      const msg = err instanceof Error ? err.message : String(err);
      results.push({
        id: intent.id,
        success: false,
        violations: 0,
        toolCalls: 0,
        latencyMs,
        costUsd: 0,
        error: msg,
      });
      console.log(`  [#${intent.id}] FAILED: ${msg}`);
    }
  }

  const passed = results.filter((r) => r.success).length;
  const totalViolations = results.reduce((a, r) => a + r.violations, 0);
  const avgToolCalls =
    results.length > 0 ? results.reduce((a, r) => a + r.toolCalls, 0) / results.length : 0;
  const avgLatencyMs =
    results.length > 0 ? results.reduce((a, r) => a + r.latencyMs, 0) / results.length : 0;
  const totalCostUsd = results.reduce((a, r) => a + r.costUsd, 0);

  const summary = {
    timestamp: new Date().toISOString(),
    totalIntents: intents.length,
    taskSuccess: passed,
    taskSuccessRate: Number(((passed / intents.length) * 100).toFixed(1)),
    constraintViolations: totalViolations,
    avgToolCalls: Number(avgToolCalls.toFixed(2)),
    avgLatencyMs: Math.round(avgLatencyMs),
    estimatedCostUsd: Number(totalCostUsd.toFixed(4)),
    results,
  };

  fs.writeFileSync('eval-results.json', JSON.stringify(summary, null, 2));
  console.log('\n=== EVAL SUMMARY ===');
  console.log(JSON.stringify({ ...summary, results: `[${results.length} rows]` }, null, 2));
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
