import { chromium, expect, test } from '@playwright/test';

test('每页只问一题，重开浏览器后从下一题继续', async ({ baseURL }, testInfo) => {
  const profilePath = testInfo.outputPath('browser-profile');
  const options = { baseURL, channel: process.env.PLAYWRIGHT_CHANNEL, viewport: { width: 390, height: 844 } };
  const firstBrowser = await chromium.launchPersistentContext(profilePath, options);

  try {
    const page = await firstBrowser.newPage();
    await page.goto('/');
    await page.getByRole('button', { name: '开始测评' }).click();
    await expect(page.getByRole('radio')).toHaveCount(2);
    await page.getByRole('radio', { name: '女性' }).check();
    await expect(page.getByRole('radio', { name: '减重' })).toHaveCount(0);
    await page.getByRole('button', { name: '保存并继续' }).click();
    await page.getByRole('radio', { name: '减重' }).check();
    await page.getByRole('button', { name: '保存并继续' }).click();
    await page.getByLabel('年龄（岁）').fill('0024');
    await page.getByRole('button', { name: '保存并继续' }).click();
    await expect(page.getByRole('main').getByRole('alert')).toHaveText('数字开头不能有多余的 0。');
    await page.getByLabel('年龄（岁）').fill('35');
    await page.getByRole('button', { name: '保存并继续' }).click();
    await expect(page.getByRole('heading', { name: '身高' })).toBeVisible();
    await expect(page.getByRole('textbox')).toHaveCount(1);
    await expect(page.getByRole('main').getByRole('status')).toHaveText('已保存');
    const session = (await firstBrowser.cookies()).find(({ name }) => name === 'assessment_session');
    expect(session?.httpOnly).toBe(true);
    expect(session?.expires).toBeGreaterThan(Date.now() / 1000);
  } finally {
    await firstBrowser.close();
  }

  const reopenedBrowser = await chromium.launchPersistentContext(profilePath, options);
  try {
    const page = await reopenedBrowser.newPage();
    const restoreResponse = page.waitForResponse((response) => response.url().endsWith('/api/assessments/current'));
    await page.goto('/');
    const restored = await restoreResponse;
    expect(restored.status()).toBe(200);
    expect((await restored.json()).assessment).toMatchObject({
      gender: 'female', goal: 'lose_weight', age: 35, heightCm: null,
      currentStep: 'body', status: 'draft', version: 3,
    });
    await expect(page.getByRole('main').getByRole('status')).toHaveText('已恢复上次进度');
    await expect(page.getByRole('heading', { name: '身高' })).toBeVisible();

    await page.getByRole('button', { name: '上一题' }).click();
    await expect(page.getByLabel('年龄（岁）')).toHaveValue('35');
    await page.getByRole('button', { name: '保存并继续' }).click();
    for (const [label, value] of [['身高（cm）', '170.25'], ['当前体重（kg）', '75.50'], ['目标体重（kg）', '68']]) {
      await page.getByLabel(label).fill(`0${value}`);
      await page.getByRole('button', { name: '保存并继续' }).click();
      await expect(page.getByRole('main').getByRole('alert')).toHaveText('数字开头不能有多余的 0。');
      await page.getByLabel(label).fill(value);
      await expect(page.getByRole('textbox')).toHaveCount(1);
      await page.getByRole('button', { name: '保存并继续' }).click();
    }
    await page.getByRole('radio', { name: '每周 3–4 次' }).check();
    await page.getByRole('button', { name: '保存并继续' }).click();
    await expect(page.getByRole('heading', { name: '提交测评' })).toBeVisible();
    await expect(page.getByText('每周 3–4 次', { exact: true })).toBeVisible();

    await page.getByRole('button', { name: '修改健康目标' }).click();
    await expect(page.getByRole('radio', { name: '减重' })).toBeChecked();
    await page.getByRole('radio', { name: '维持健康体重' }).check();
    await page.getByRole('button', { name: '保存并继续' }).click();
    await expect(page.getByRole('heading', { name: '目标体重' })).toBeVisible();
    await page.getByRole('button', { name: '保存并继续' }).click();
    await expect(page.getByRole('main').getByRole('alert')).toContainText('目标范围');
    await page.getByLabel('目标体重（kg）').fill('75');
    await page.getByRole('button', { name: '保存并继续' }).click();
    await expect(page.getByRole('heading', { name: '提交测评' })).toBeVisible();
    await expect(page.getByText('维持健康体重', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: '修改当前体重' }).click();
    await expect(page.getByLabel('当前体重（kg）')).toHaveValue('75.5');
    await expect(page.getByLabel('目标体重（kg）')).toHaveCount(0);
    await page.getByLabel('当前体重（kg）').fill('74.75');
    await page.getByRole('button', { name: '保存并继续' }).click();
    await expect(page.getByRole('heading', { name: '提交测评' })).toBeVisible();
    await page.getByRole('button', { name: '修改运动频率' }).click();
    await expect(page.getByRole('radio', { name: '每周 3–4 次' })).toBeChecked();
    await page.getByRole('radio', { name: '每周 1–2 次' }).check();
    await page.getByRole('button', { name: '保存并继续' }).click();
    await expect(page.getByRole('heading', { name: '提交测评' })).toBeVisible();
    const current = await reopenedBrowser.request.get('/api/assessments/current');
    expect((await current.json()).assessment).toMatchObject({
      goal: 'maintain_weight', weightKg: 74.75, targetWeightKg: 75, activityLevel: 'one_or_two_per_week',
      currentStep: 'submit', version: 11,
    });

    await page.getByRole('button', { name: '提交测评', exact: true }).click();
    await expect(page.getByRole('heading', { name: '测评结果' })).toBeVisible();
    await expect(page.getByText(/当前数值处于超重区间/)).toBeVisible();
    await expect(page.getByText('建议摄入量（估算）', { exact: true })).toHaveCount(0);
    await expect(page.getByText('目标预测日期', { exact: true })).toHaveCount(0);
    const forecast = page.getByRole('img', { name: /体重预测/ });
    await expect(forecast).toHaveCount(0);
    await page.getByRole('button', { name: '模拟支付并解锁' }).click();
    await expect(page.getByText('目标预测日期', { exact: true })).toBeVisible();
    await expect(page.getByText('维持体重，无目标日期', { exact: true })).toBeVisible();
    await expect(forecast).toBeVisible();
    const points = await forecast.locator('polyline').getAttribute('points');
    expect(points).toBeTruthy();
    const result = await page.getByRole('main').locator('dl').innerText();
    await page.reload();
    await expect(page.getByRole('heading', { name: '测评结果' })).toBeVisible();
    await expect(page.getByRole('main').locator('dl')).toHaveText(result, { useInnerText: true });
    await expect(forecast).toBeVisible();
    await expect(forecast.locator('polyline')).toHaveAttribute('points', points!);
  } finally {
    await reopenedBrowser.close();
  }
});

test('浏览器校验增重与减重的目标方向和极端目标', async ({ page }) => {
  await page.goto('/');
  const next = page.getByRole('button', { name: '保存并继续' });
  const error = page.getByRole('main').getByRole('alert');
  await page.getByRole('button', { name: '开始测评' }).click();
  await page.getByRole('radio', { name: '男性' }).check();
  await next.click();
  await page.getByRole('radio', { name: '增重', exact: true }).check();
  await next.click();

  for (const [label, value] of [['年龄（岁）', '35'], ['身高（cm）', '170'], ['当前体重（kg）', '75']]) {
    await page.getByLabel(label).fill(value);
    await expect(page.getByRole('textbox')).toHaveCount(1);
    await next.click();
  }

  const target = page.getByLabel('目标体重（kg）');
  await target.fill('75');
  await next.click();
  await expect(error).toHaveText('增重的目标体重必须高于当前体重。');
  await target.fill('78');
  await next.click();
  await page.getByRole('radio', { name: '每周 3–4 次' }).check();
  await next.click();
  await page.getByRole('button', { name: '修改健康目标' }).click();
  await page.getByRole('radio', { name: '减重', exact: true }).check();
  await next.click();

  await expect(target).toHaveValue('78');
  await next.click();
  await expect(error).toHaveText('减重的目标体重必须低于当前体重。');
  await target.fill('30');
  await next.click();
  await expect(error).toContainText('目标体重换算的 BMI 超出');
  await target.fill('68');
  await next.click();
  await expect(page.getByRole('heading', { name: '提交测评' })).toBeVisible();
  await expect(page.getByText('68 kg', { exact: true })).toBeVisible();
});
