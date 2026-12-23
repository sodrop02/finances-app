import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { prisma } from '../db.js';
import { requireAuth } from '../auth.js';

// Balances the user tracks by hand — nothing Plaid-linked covers them (e.g.
// an HSA). Included in net worth alongside synced Plaid accounts.
export async function manualAccountRoutes(app: FastifyInstance) {
  app.get('/api/manual-accounts', { preHandler: requireAuth }, async () => {
    const accounts = await prisma.manualAccount.findMany({ orderBy: { createdAt: 'asc' } });
    return { accounts };
  });

  app.post('/api/manual-accounts', { preHandler: requireAuth }, async (request, reply) => {
    const body = z
      .object({
        name: z.string().min(1),
        type: z.string().min(1),
        balanceCents: z.number().int(),
        isLiability: z.boolean().default(false),
      })
      .safeParse(request.body ?? {});
    if (!body.success) return reply.code(400).send({ error: 'bad request' });

    const account = await prisma.manualAccount.create({ data: body.data });
    return reply.code(201).send({ account });
  });

  app.patch('/api/manual-accounts/:id', { preHandler: requireAuth }, async (request, reply) => {
    const params = z.object({ id: z.string() }).parse(request.params);
    const body = z
      .object({
        name: z.string().min(1).optional(),
        type: z.string().min(1).optional(),
        balanceCents: z.number().int().optional(),
        isLiability: z.boolean().optional(),
      })
      .safeParse(request.body ?? {});
    if (!body.success) return reply.code(400).send({ error: 'bad request' });

    const account = await prisma.manualAccount.update({ where: { id: params.id }, data: body.data });
    return { account };
  });

  app.delete('/api/manual-accounts/:id', { preHandler: requireAuth }, async (request, reply) => {
    const params = z.object({ id: z.string() }).parse(request.params);
    await prisma.manualAccount.delete({ where: { id: params.id } });
    return reply.code(204).send();
  });
}
