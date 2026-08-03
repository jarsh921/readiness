import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

// Seeded issue: fetches each user's posts one at a time inside a loop,
// instead of a single batched findMany({ where: { authorId: { in: [...] } } }) —
// should trip reliability.n-plus-one-query.
export async function getUsersWithPosts(userIds: string[]) {
  const results = [];
  for (const id of userIds) {
    const posts = await prisma.post.findMany({ where: { authorId: id } });
    results.push({ id, posts });
  }
  return results;
}
