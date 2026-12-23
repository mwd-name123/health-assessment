import { createHash, randomBytes } from 'node:crypto';
import type { NextRequest } from 'next/server';
import { db } from './db';

export const sessionCookie = 'assessment_session';
export const sessionLifetimeSeconds = 30 * 24 * 60 * 60;

function digest(token: string) {
  return createHash('sha256').update(token).digest('hex');
}

export async function sessionUser(request: NextRequest) {
  const token = request.cookies.get(sessionCookie)?.value;
  if (!token || !/^[a-f0-9]{64}$/.test(token)) return null;

  const session = await db().session.findUnique({
    where: { tokenDigest: digest(token) },
    select: { userId: true, expiresAt: true },
  });
  return session && session.expiresAt.getTime() > Date.now() ? session.userId : null;
}

export async function createSession() {
  const token = randomBytes(32).toString('hex');
  const user = await db().user.create({
    data: {
      assessment: { create: {} },
      sessions: {
        create: {
          tokenDigest: digest(token),
          expiresAt: new Date(Date.now() + sessionLifetimeSeconds * 1000),
        },
      },
    },
    select: { id: true },
  });
  return { token, userId: user.id };
}
