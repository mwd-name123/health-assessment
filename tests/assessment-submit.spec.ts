import { expect, test } from '@playwright/test';
import { Pool } from 'pg';
import { completeAnswers } from '../src/assessment-contract';
import type { CompleteAnswers } from '../src/assessment-contract';
import { calculateAssessment, projectWeightCurve } from '../src/server/assessment/calculate';

const profile = { gender: 'female', goal: 'lose_weight' } as const;
const body = { age: 35, heightCm: 170, weightKg: 75, targetWeightKg: 68 };
const activity = { activityLevel: 'three_or_four_per_week' } as const;

const inputBoundaries = [
  {
    field: 'age', label: '年龄', outside: [17, 121], invalidDecimal: 35.5,
    valid: [{ age: 18 }, { age: 120 }],
  },
  {
    field: 'heightCm', label: '身高', outside: [89.99, 243.01], invalidDecimal: 170.001,
    valid: [{ heightCm: 90, weightKg: 40, targetWeightKg: 40 }, { heightCm: 243 }],
  },
  {
    field: 'weightKg', label: '体重', outside: [24.99, 300.01], invalidDecimal: 75.001,
    valid: [{ heightCm: 140, weightKg: 25, targetWeightKg: 25 }, { heightCm: 230, weightKg: 300, targetWeightKg: 300 }],
  },
] satisfies Array<{
  field: 'age' | 'heightCm' | 'weightKg';
  label: string;
  outside: number[];
  invalidDecimal: number;
  valid: Partial<CompleteAnswers>[];
}>;

for (const { field, label, outside, invalidDecimal, valid } of inputBoundaries) {
  test(`算法输入校验：${label}缺失、非法、越界及有效边界`, () => {
    const answers: CompleteAnswers = { ...profile, ...body, ...activity, goal: 'maintain_weight', targetWeightKg: 75 };
    const missing: Partial<CompleteAnswers> = { ...answers };
    delete missing[field];
    const malformed = [null, String(answers[field]), {}, true, NaN, Infinity, -Infinity, invalidDecimal];

    // Use the same schema as submission, so invalid data is rejected before calculation.
    for (const [description, input] of [
      ['缺失字段', missing],
      ...[...malformed, ...outside].map((value) => [String(value), { ...answers, [field]: value }] as const),
    ] as const) {
      const parsed = completeAnswers.safeParse(input);
      expect(parsed.success, `${label}：${description}`).toBe(false);
      expect(parsed.error?.issues.map((issue) => issue.path)).toContainEqual([field]);
    }

    for (const boundary of valid) {
      const parsed = completeAnswers.parse({ ...answers, ...boundary });
      const calculation = calculateAssessment(parsed, new Date('2026-01-01T00:00:00Z'));
      expect(calculation, `${label}边界：${parsed[field]}`).toHaveProperty('result');
    }
  });
}

test('BMI、摄入量和 UTC 预测日期使用固定输入与基准日期', () => {
  const answers = { ...profile, ...body, ...activity };
  const submittedAt = new Date('2026-01-01T23:30:00Z');
  const calculation = calculateAssessment(answers, submittedAt);
  expect(calculation).toMatchObject({
    result: { bmi: 25.95, suggestedCalories: 1965, targetDate: new Date('2026-07-16T00:00:00Z'), algorithmVersion: 'estimate-v3' },
  });
  expect(calculation.result?.curve).toHaveLength(29);
  expect(calculation.result?.curve.slice(0, 2)).toEqual([
    { date: '2026-01-01', weightKg: 75 }, { date: '2026-01-08', weightKg: 74.75 },
  ]);
  expect(calculation.result?.curve.at(-1)).toEqual({ date: '2026-07-16', weightKg: 68 });
  const maintenance = calculateAssessment({ ...answers, goal: 'maintain_weight', targetWeightKg: 72 }, submittedAt);
  expect(maintenance).toMatchObject({
    result: { suggestedCalories: 2215, targetDate: null },
  });
  expect(maintenance.result?.curve.map(({ weightKg }) => weightKg)).toEqual([75, 75, 75, 75, 75]);
  const gain = calculateAssessment({ ...answers, goal: 'gain_weight', targetWeightKg: 75.5 }, submittedAt);
  expect(gain.result?.curve).toEqual([
    { date: '2026-01-01', weightKg: 75 }, { date: '2026-01-08', weightKg: 75.25 }, { date: '2026-01-15', weightKg: 75.5 },
  ]);
  expect(calculateAssessment({ ...answers, targetWeightKg: 75 }, submittedAt)).toHaveProperty('error');
  expect(calculateAssessment({ ...answers, targetWeightKg: 30 }, submittedAt)).toHaveProperty('code', 'INVALID_GOAL');
  expect(calculateAssessment({ ...answers, weightKg: 200 }, submittedAt)).toHaveProperty('code', 'INVALID_MEASUREMENTS');
  expect(calculateAssessment({ ...answers, weightKg: 52, targetWeightKg: 50 }, submittedAt)).toMatchObject({ result: { bmi: 17.99 } });
  expect(projectWeightCurve({ weightKg: 75, targetWeightKg: 74.74 }, submittedAt, new Date('2026-01-09'))).toEqual([
    { date: '2026-01-01', weightKg: 75 }, { date: '2026-01-08', weightKg: 74.75 }, { date: '2026-01-09', weightKg: 74.74 },
  ]);
  const flat = projectWeightCurve({ weightKg: 75, targetWeightKg: 75 }, submittedAt, null);
  expect(flat.map(({ weightKg }) => weightKg)).toEqual([75, 75, 75, 75, 75]);
  expect(flat.at(-1)?.date).toBe('2026-01-29');
});

test('提交校验、并发重试和单条持久化结果', async ({ request, playwright, baseURL }) => {
  const { assessment } = await (await request.post('/api/sessions')).json();
  const base = `/api/assessments/${assessment.id}`;
  const submit = `${base}/submit`;

  const outsider = await playwright.request.newContext({ baseURL });
  try {
    expect((await outsider.post(submit, { data: { version: 0 } })).status()).toBe(401);
    await outsider.post('/api/sessions');
    expect((await outsider.post(submit, { data: { version: 0 } })).status()).toBe(404);
    expect((await (await outsider.get('/api/assessments/current')).json()).result).toBeUndefined();
  } finally {
    await outsider.dispose();
  }

  expect((await request.post(submit, { data: { version: 0 } })).status()).toBe(422);
  for (const [version, [step, answers]] of ([
    ['profile', profile], ['body', body], ['activity', activity],
  ] as const).entries()) {
    expect((await request.patch(`${base}/steps/${step}`, { data: { ...answers, version } })).status()).toBe(200);
  }
  expect((await request.post(submit, { data: { version: 2 } })).status()).toBe(409);
  expect((await request.post(submit, { data: { version: 3, bmi: 1 } })).status()).toBe(422);

  const responses = await Promise.all(Array.from({ length: 3 }, () => request.post(submit, { data: { version: 3 } })));
  expect(responses.map((response) => response.status())).toEqual([200, 200, 200]);
  const views = await Promise.all(responses.map((response) => response.json()));
  const [saved] = views;
  expect(views).toEqual([saved, saved, saved]);
  expect(saved.assessment).toMatchObject({ status: 'completed', version: 4 });
  expect(saved.result).toEqual({ bmi: 25.95, requiresPayment: true });
  expect(await (await request.post(submit, { data: { version: 3 } })).json()).toEqual(saved);
  expect(await (await request.get('/api/assessments/current')).json()).toEqual(saved);
  expect((await request.patch(`${base}/steps/activity`, { data: { ...activity, version: 4 } })).status()).toBe(409);

  const database = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
  try {
    const { rows } = await database.query('SELECT "inputSnapshot" FROM "AssessmentResult" WHERE "assessmentId" = $1', [assessment.id]);
    expect(rows).toHaveLength(1);
    expect(rows[0].inputSnapshot).toEqual({ ...profile, ...body, ...activity });
  } finally {
    await database.end();
  }
});

test('所有结果响应均按会话订阅裁剪，模拟支付并发重放只开通一次', async ({ request, playwright, baseURL }) => {
  const { assessment } = await (await request.post('/api/sessions')).json();
  const base = `/api/assessments/${assessment.id}`;
  for (const [version, [step, answers]] of ([
    ['profile', profile], ['body', body], ['activity', activity],
  ] as const).entries()) {
    expect((await request.patch(`${base}/steps/${step}`, { data: { ...answers, version } })).status()).toBe(200);
  }

  const readViews = async () => Promise.all([
    request.post(`${base}/submit`, { data: { version: 3 } }),
    request.get('/api/assessments/current'),
    request.post('/api/sessions'),
  ]);
  const submitted = await request.post(`${base}/submit`, { data: { version: 3 } });
  for (const response of [submitted, ...await readViews()]) {
    expect(response.ok()).toBe(true);
    expect(response.headers()['cache-control']).toContain('no-store');
    const view = await response.json();
    expect(view.result).toEqual({ bmi: 25.95, requiresPayment: true });
    expect(JSON.stringify(view)).not.toMatch(/"(?:suggestedCalories|targetDate|curve|inputSnapshot|algorithmVersion)"\s*:/);
  }

  const outsider = await playwright.request.newContext({ baseURL });
  const database = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
  try {
    const persistedCurve = async () => (await database.query(
      'SELECT curve FROM "AssessmentResult" WHERE "assessmentId" = $1', [assessment.id],
    )).rows[0].curve;
    const originalCurve = await persistedCurve();
    expect(originalCurve).toHaveLength(29);
    expect(originalCurve.at(-1).weightKg).toBe(68);
    expect((await outsider.post('/pay')).status()).toBe(401);
    const other = (await (await outsider.post('/api/sessions')).json()).assessment;
    const otherBase = `/api/assessments/${other.id}`;
    for (const [version, [step, answers]] of ([
      ['profile', profile], ['body', body], ['activity', activity],
    ] as const).entries()) {
      expect((await outsider.patch(`${otherBase}/steps/${step}`, { data: { ...answers, version } })).status()).toBe(200);
    }
    expect((await outsider.post(`${otherBase}/submit`, { data: { version: 3 } })).status()).toBe(200);

    const payments = await Promise.all([
      request.post('/pay'), request.post('/pay'), request.post('/pay', { data: { assessmentId: other.id } }),
    ]);
    for (const payment of payments) {
      expect(payment.status()).toBe(200);
      expect(await payment.json()).toEqual({ active: true });
    }

    const subscriptions = async () => (await database.query(
      'SELECT s."active", s."activatedAt" FROM "Subscription" s JOIN "Assessment" a ON a."userId" = s."userId" WHERE a.id = $1',
      [assessment.id],
    )).rows;
    const activated = await subscriptions();
    expect(activated).toEqual([{ active: true, activatedAt: expect.any(Date) }]);
    expect((await request.post('/pay')).status()).toBe(200);
    expect(await subscriptions()).toEqual(activated);

    for (const response of await readViews()) {
      expect((await response.json()).result).toEqual({
        bmi: 25.95, requiresPayment: false, suggestedCalories: 1965, targetDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
        curve: originalCurve,
      });
    }
    expect((await (await outsider.get('/api/assessments/current')).json()).result).toEqual({ bmi: 25.95, requiresPayment: true });

    // Simulate a result saved before the curve was generated on submission.
    await database.query('UPDATE "AssessmentResult" SET curve = $1, "algorithmVersion" = $2 WHERE "assessmentId" = $3', ['[]', 'estimate-v1', assessment.id]);
    const legacyView = await (await request.get('/api/assessments/current')).json();
    expect(legacyView.result.curve).toEqual(originalCurve);
    expect(await persistedCurve()).toEqual(originalCurve);
  } finally {
    await outsider.dispose();
    await database.end();
  }
});
