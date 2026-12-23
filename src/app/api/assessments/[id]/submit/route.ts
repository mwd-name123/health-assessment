import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { submitInput } from '@/assessment-contract';
import { submitAssessment } from '@/server/assessment/service';
import { apiError, json } from '@/server/http';
import { sessionUser } from '@/server/session';

export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const userId = await sessionUser(request);
  if (!userId) return apiError(401, 'NO_SESSION', '测评会话已失效，请重新进入。');

  const { id } = await context.params;
  if (!z.uuid().safeParse(id).success) return apiError(404, 'NOT_FOUND', '找不到测评。');
  const contentType = request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
  if (contentType !== 'application/json') return apiError(415, 'UNSUPPORTED_MEDIA_TYPE', '请使用 JSON 提交。');
  const input = submitInput.safeParse(await request.json().catch(() => null));
  if (!input.success) return apiError(422, 'INVALID_SUBMIT', '请提交有效的草稿版本。');

  const result = await submitAssessment(userId, id, input.data.version);
  switch (result.outcome) {
    case 'missing': return apiError(404, 'NOT_FOUND', '找不到测评。');
    case 'conflict': return apiError(409, 'VERSION_CONFLICT', '草稿有更新，请刷新页面。');
    case 'incomplete': return apiError(422, 'INCOMPLETE_ASSESSMENT', '请先完成三步测评。');
    case 'invalid_input': return apiError(422, result.code, result.message);
    case 'submitted': return json(result.view);
  }
}
