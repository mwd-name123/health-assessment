import { expect, test } from '@playwright/test';

test('单题保存校验顺序，并按目标验证目标体重', async ({ request }) => {
  const { assessment } = await (await request.post('/api/sessions')).json();
  const base = `/api/assessments/${assessment.id}`;
  const answer = (step: string, question: string, value: string | number, version: number) =>
    request.patch(`${base}/steps/${step}?question=${question}`, { data: { value, version } });

  expect((await answer('body', 'age', 35, 0)).status()).toBe(409);
  expect((await answer('profile', 'age', 35, 0)).status()).toBe(404);
  expect((await answer('profile', 'gender', 'invalid', 0)).status()).toBe(422);
  expect((await answer('profile', 'gender', 'other', 0)).status()).toBe(422);
  expect((await request.patch(`${base}/steps/profile`, {
    data: { gender: 'other', goal: 'lose_weight', version: 0 },
  })).status()).toBe(422);
  const gender = await answer('profile', 'gender', 'female', 0);
  expect(gender.status()).toBe(200);
  expect(await (await answer('profile', 'gender', 'female', 0)).json()).toEqual(await gender.json());

  expect((await answer('profile', 'goal', 'maintain_weight', 0)).status()).toBe(409);
  expect((await answer('profile', 'goal', 'maintain_weight', 1)).status()).toBe(200);
  expect((await answer('body', 'age', 35, 2)).status()).toBe(200);
  expect((await answer('body', 'heightCm', '170', 3)).status()).toBe(422);
  expect((await answer('body', 'heightCm', 170, 3)).status()).toBe(200);
  const extremeCurrent = await answer('body', 'weightKg', 200, 4);
  expect(extremeCurrent.status()).toBe(422);
  expect((await extremeCurrent.json()).error.code).toBe('INVALID_MEASUREMENTS');
  expect((await answer('body', 'weightKg', 75, 4)).status()).toBe(200);
  expect((await answer('activity', 'activityLevel', 'three_or_four_per_week', 5)).status()).toBe(409);
  expect((await answer('body', 'targetWeightKg', '075', 5)).status()).toBe(422);
  expect((await answer('body', 'targetWeightKg', 78.76, 5)).status()).toBe(422);
  expect((await answer('body', 'targetWeightKg', 71.24, 5)).status()).toBe(422);
  expect((await answer('body', 'targetWeightKg', 71.25, 5)).status()).toBe(200);
  const activity = await answer('activity', 'activityLevel', 'three_or_four_per_week', 6);
  expect(activity.status()).toBe(200);
  expect((await activity.json()).assessment).toMatchObject({ targetWeightKg: 71.25, currentStep: 'submit', version: 7 });

  const change = await answer('profile', 'goal', 'gain_weight', 7);
  expect((await change.json()).assessment).toMatchObject({ activityLevel: 'three_or_four_per_week', currentStep: 'body', version: 8 });
  expect((await request.post(`${base}/submit`, { data: { version: 8 } })).status()).toBe(422);
  expect((await answer('body', 'targetWeightKg', 75, 8)).status()).toBe(422);
  const extremeTarget = await answer('body', 'targetWeightKg', 200, 8);
  expect(extremeTarget.status()).toBe(422);
  expect((await extremeTarget.json()).error.message).toContain('BMI');
  expect((await answer('body', 'targetWeightKg', 78, 8)).status()).toBe(200);
  expect((await request.post(`${base}/submit`, { data: { version: 9 } })).status()).toBe(200);
});

test('会话复用、校验输入和重复保存', async ({ request }) => {
  expect((await request.get('/api/assessments/current')).status()).toBe(401);
  const started = await request.post('/api/sessions');
  expect(started.status()).toBe(201);
  const { assessment } = await started.json();
  expect(assessment).toMatchObject({ currentStep: 'profile', version: 0, gender: null, goal: null });

  const reused = await request.post('/api/sessions');
  expect(reused.status()).toBe(200);
  expect((await reused.json()).assessment.id).toBe(assessment.id);

  const step = `/api/assessments/${assessment.id}/steps/profile`;
  const answers = { gender: 'female', goal: 'lose_weight', version: 0 };
  for (const data of [{ ...answers, gender: 'unknown' }, { ...answers, version: '0' }, { ...answers, active: true }]) {
    expect((await request.patch(step, { data })).status()).toBe(422);
  }
  expect((await request.patch(`/api/assessments/${assessment.id}/steps/submit`, { data: answers })).status()).toBe(404);
  expect((await (await request.get('/api/assessments/current')).json()).assessment).toEqual(assessment);

  const saved = await request.patch(step, { data: answers });
  const savedBody = await saved.json();
  expect(saved.status()).toBe(200);
  expect(savedBody.assessment).toMatchObject({ gender: 'female', goal: 'lose_weight', version: 1, currentStep: 'body' });
  expect(await (await request.patch(step, { data: answers })).json()).toEqual(savedBody);
  expect(await (await request.get('/api/assessments/current')).json()).toEqual(savedBody);
});

test('外部会话无法修改草稿，并发更新只接受一个不同的答案', async ({ request, playwright, baseURL }) => {
  const { assessment } = await (await request.post('/api/sessions')).json();
  const step = `/api/assessments/${assessment.id}/steps/profile`;
  const answers = { gender: 'female', goal: 'lose_weight', version: 0 };

  const outsider = await playwright.request.newContext({ baseURL });
  try {
    expect((await outsider.patch(step, { data: answers })).status()).toBe(401);
    await outsider.post('/api/sessions');
    expect((await outsider.patch(step, { data: answers })).status()).toBe(404);
  } finally {
    await outsider.dispose();
  }

  const responses = await Promise.all([
    request.patch(step, { data: answers }),
    request.patch(step, { data: { ...answers, goal: 'maintain_weight' } }),
  ]);
  expect(responses.map((response) => response.status()).sort()).toEqual([200, 409]);
  const accepted = responses.find((response) => response.ok())!;
  const current = await (await request.get('/api/assessments/current')).json();
  expect(current).toEqual(await accepted.json());
  expect(current.assessment.version).toBe(1);
});

test('身体数据校验、步骤顺序、重复保存和版本冲突', async ({ request }) => {
  const { assessment } = await (await request.post('/api/sessions')).json();
  const steps = `/api/assessments/${assessment.id}/steps`;
  const body = { age: 35, heightCm: 170.25, weightKg: 75.01, targetWeightKg: 68, version: 1 };

  const premature = await request.patch(`${steps}/body`, { data: { ...body, version: 0 } });
  expect(premature.status()).toBe(409);
  expect((await premature.json()).error.code).toBe('STEP_OUT_OF_ORDER');

  const profile = await request.patch(`${steps}/profile`, {
    data: { gender: 'female', goal: 'lose_weight', version: 0 },
  });
  expect(profile.status()).toBe(200);
  const before = await profile.json();
  expect(before.assessment).toMatchObject({ currentStep: 'body', age: null, weightKg: null, version: 1 });

  const invalidInputs = [
    { ...body, age: undefined }, { ...body, age: 17 }, { ...body, age: 120.1 }, { ...body, age: 35.5 },
    { ...body, heightCm: 89.99 }, { ...body, heightCm: '170.25' }, { ...body, heightCm: 170.255 },
    { ...body, weightKg: 0 }, { ...body, weightKg: 300.01 }, { ...body, targetWeightKg: null }, { ...body, goal: 'maintain_weight' },
  ];
  for (const data of invalidInputs) {
    expect((await request.patch(`${steps}/body`, { data })).status()).toBe(422);
  }
  expect(await (await request.get('/api/assessments/current')).json()).toEqual(before);

  const [save, other] = await Promise.all([
    request.patch(`${steps}/body`, { data: body }),
    request.patch(`${steps}/body`, { data: { ...body, weightKg: 88.75 } }),
  ]);
  expect([save.status(), other.status()].sort()).toEqual([200, 409]);
  const winner = await (save.ok() ? save : other).json();
  expect(winner.assessment).toMatchObject({ gender: 'female', goal: 'lose_weight', currentStep: 'activity', version: 2 });
  const replay = { ...body, weightKg: winner.assessment.weightKg };
  expect(await (await request.patch(`${steps}/body`, { data: replay })).json()).toEqual(winner);

  for (const [weightKg, targetWeightKg] of [[25, 100], [300, 25]]) {
    expect((await request.patch(`${steps}/body`, {
      data: { age: 18, heightCm: 243, weightKg, targetWeightKg, version: 2 },
    })).status()).toBe(422);
  }
  const boundary = { age: 18, heightCm: 243, weightKg: 300, targetWeightKg: 100, version: 2 };
  const updated = await request.patch(`${steps}/body`, { data: boundary });
  expect(updated.status()).toBe(200);
  const latest = await updated.json();
  expect(latest.assessment).toMatchObject({ ...boundary, version: 3, currentStep: 'activity' });
  expect(await (await request.get('/api/assessments/current')).json()).toEqual(latest);
});

test('运动频率校验、顺序和版本控制，并保存待提交草稿', async ({ request, playwright, baseURL }) => {
  const { assessment } = await (await request.post('/api/sessions')).json();
  const steps = `/api/assessments/${assessment.id}/steps`;
  const answers = { activityLevel: 'three_or_four_per_week', version: 2 };
  expect((await request.patch(`${steps}/activity`, { data: { ...answers, version: 0 } })).status()).toBe(409);

  expect((await request.patch(`${steps}/profile`, {
    data: { gender: 'female', goal: 'lose_weight', version: 0 },
  })).status()).toBe(200);
  const premature = await request.patch(`${steps}/activity`, { data: { ...answers, version: 1 } });
  expect(premature.status()).toBe(409);
  expect((await premature.json()).error.code).toBe('STEP_OUT_OF_ORDER');

  const body = { age: 35, heightCm: 170.25, weightKg: 75.01, targetWeightKg: 68 };
  const savedBody = await request.patch(`${steps}/body`, { data: { ...body, version: 1 } });
  expect(savedBody.status()).toBe(200);
  const before = await savedBody.json();
  expect(before.assessment).toMatchObject({ activityLevel: null, currentStep: 'activity', version: 2 });

  const outsider = await playwright.request.newContext({ baseURL });
  try {
    await outsider.post('/api/sessions');
    expect((await outsider.patch(`${steps}/activity`, { data: answers })).status()).toBe(404);
  } finally {
    await outsider.dispose();
  }

  for (const data of [
    { version: 2 }, { ...answers, activityLevel: null }, { ...answers, activityLevel: 'daily' },
    { ...answers, version: '2' }, { ...answers, status: 'completed' },
  ]) {
    expect((await request.patch(`${steps}/activity`, { data })).status()).toBe(422);
  }
  expect(await (await request.get('/api/assessments/current')).json()).toEqual(before);

  const [first, second] = await Promise.all([
    request.patch(`${steps}/activity`, { data: answers }),
    request.patch(`${steps}/activity`, { data: { ...answers, activityLevel: 'less_than_weekly' } }),
  ]);
  expect([first.status(), second.status()].sort()).toEqual([200, 409]);
  const saved = await (first.ok() ? first : second).json();
  expect(saved.assessment).toMatchObject({
    ...body, gender: 'female', goal: 'lose_weight', currentStep: 'submit', status: 'draft', version: 3,
    activityLevel: first.ok() ? 'three_or_four_per_week' : 'less_than_weekly',
  });
  const replay = { activityLevel: saved.assessment.activityLevel, version: 2 };
  expect(await (await request.patch(`${steps}/activity`, { data: replay })).json()).toEqual(saved);
  expect(await (await request.get('/api/assessments/current')).json()).toEqual(saved);
});
