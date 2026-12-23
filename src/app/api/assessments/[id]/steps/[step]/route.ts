import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { activityInput, bodyInput, parseQuestionAnswer, profileInput, questionSteps } from '@/assessment-contract';
import type { AssessmentQuestion } from '@/assessment-contract';
import { saveQuestion, saveStep } from '@/server/assessment/service';
import { apiError, json } from '@/server/http';
import { sessionUser } from '@/server/session';

const stepName = z.enum(['profile', 'body', 'activity']);
const steps = {
  profile: {
    schema: profileInput.transform((input) => ({ step: 'profile', input }) as const),
    error: { code: 'INVALID_PROFILE', message: '性别请选择男性或女性，并填写有效的目标。' },
  },
  body: {
    schema: bodyInput.transform((input) => ({ step: 'body', input }) as const),
    error: { code: 'INVALID_BODY', message: '请填写有效的年龄、身高和体重，数值须在表单标注的范围内。' },
  },
  activity: {
    schema: activityInput.transform((input) => ({ step: 'activity', input }) as const),
    error: { code: 'INVALID_ACTIVITY', message: '请选择有效的运动频率。' },
  },
};

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string; step: string }> },
) {
  const userId = await sessionUser(request);
  if (!userId) return apiError(401, 'NO_SESSION', '测评会话已失效，请重新进入。');

  const { id, step } = await context.params;
  const parsedStep = stepName.safeParse(step);
  if (!parsedStep.success || !z.uuid().safeParse(id).success) {
    return apiError(404, 'NOT_FOUND', '找不到测评或步骤。');
  }

  const contentType = request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
  if (contentType !== 'application/json') return apiError(415, 'UNSUPPORTED_MEDIA_TYPE', '请使用 JSON 提交。');

  const payload: unknown = await request.json().catch(() => null);
  const name = request.nextUrl.searchParams.get('question');
  if (name !== null) {
    const question = name as AssessmentQuestion;
    if (!Object.hasOwn(questionSteps, question) || questionSteps[question] !== parsedStep.data) {
      return apiError(404, 'NOT_FOUND', '找不到测评题目。');
    }
    const answer = parseQuestionAnswer(question, payload);
    if (!answer.success) return apiError(422, 'INVALID_ANSWER', question === 'gender' ? '性别请选择男性或女性。' : '请检查当前题目的答案。');
    return stepResponse(await saveQuestion(userId, id, question, answer.data.value, answer.data.version));
  }

  const { schema, error } = steps[parsedStep.data];
  const update = schema.safeParse(payload);
  if (!update.success) return apiError(422, error.code, error.message);
  return stepResponse(await saveStep(userId, id, update.data));
}

function stepResponse(result: Awaited<ReturnType<typeof saveStep | typeof saveQuestion>>) {
  switch (result.outcome) {
    case 'missing': return apiError(404, 'NOT_FOUND', '找不到测评或步骤。');
    case 'locked': return apiError(409, 'ASSESSMENT_LOCKED', '测评已完成。');
    case 'out_of_order': return apiError(409, 'STEP_OUT_OF_ORDER', '请先保存前面的步骤。');
    case 'conflict': return apiError(409, 'VERSION_CONFLICT', '草稿已更新，请重新读取进度。');
    case 'invalid_goal': return apiError(422, 'INVALID_GOAL', result.message);
    case 'invalid_measurements': return apiError(422, 'INVALID_MEASUREMENTS', result.message);
    case 'saved': return json({ assessment: result.assessment });
  }
}
