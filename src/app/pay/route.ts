import type { NextRequest } from 'next/server';
import { apiError, json } from '@/server/http';
import { sessionUser } from '@/server/session';
import { activateSubscription } from '@/server/subscription';

export async function POST(request: NextRequest) {
  const userId = await sessionUser(request);
  if (!userId) return apiError(401, 'NO_SESSION', '测评会话已失效，请重新进入。');

  await activateSubscription(userId);
  return json({ active: true });
}
