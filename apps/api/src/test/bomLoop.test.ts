import { afterAll, beforeAll, expect, it } from "vitest";
import { setupApp, shop } from "./helpers.ts";

let env: Awaited<ReturnType<typeof setupApp>>;
beforeAll(async () => { env = await setupApp(); });
afterAll(async () => env.close());

it("refuses a part inside itself, at any level, and still allows shared parts", async () => {
  const { call } = await shop(env.app);
  const body = (n: string, parts: string[] = []) => ({ partNumber: n, description: n, bom: parts.map((componentItemId) => ({ componentItemId, quantityPer: 1 })) });
  const make = async (n: string, parts: string[] = []) => (await call("POST", "/items", body(n, parts))).body.id as string;
  const screw = await make("SCREW"), c = await make("C", [screw]), b = await make("B", [c, screw]), a = await make("A", [b, c, screw]);
  expect((await call("PUT", `/items/${b}`, body("B", [a]))).body.error.message).toBe("A already contains this part, so it cannot be put inside it.");
  expect((await call("PUT", `/items/${c}`, body("C", [screw, a]))).status).toBe(409); // two levels down
  expect((await call("PUT", `/items/${c}`, body("C", [c]))).status).toBe(400);
  expect((await call("GET", `/items/${c}`)).body.bom).toHaveLength(1); // nothing was changed
  expect((await call("PUT", `/items/${a}`, body("A", [b, screw]))).status).toBe(200);
});
