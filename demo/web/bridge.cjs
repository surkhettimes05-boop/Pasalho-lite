const assert = require("node:assert/strict");
const url = new URL(process.env.DATABASE_URL);
assert(
  process.env.APP_ENV === "staging" &&
    process.env.PASALHO_DEMO === "sandbox-only" &&
    url.hostname === "127.0.0.1" &&
    url.pathname === "/pasalho_sandbox" &&
    process.env.LITE_CREATOR_TOKEN?.length >= 32,
);
const server = require("fastify")(),
  fixture = require("fastify")();
const db = require("./database/connection.ts").getPool();
const { creatorStatement } = require("./services/creatorStatement.ts");
async function start() {
  await fixture.register(require("@fastify/cookie"));
  for (const fn of [
    require("./routes/founding.ts").foundingRoutes,
    require("./routes/creatorAttribution.ts").creatorAttributionRoutes,
  ])
    await fixture.register(fn, { prefix: "/api" });
  await server.register(require("./routes/liteCreators.ts").liteCreatorRoutes, {
    prefix: "/api",
  });
  server.post("/practice", async (req, reply) => {
    if (
      req.headers.authorization !==
      "Bearer " + process.env.LITE_CREATOR_TOKEN
    )
      return reply.code(401).send({});
    const { op, slug, key } = req.body;
    const c = (
      await db.query(
        "SELECT * FROM creators WHERE referral_slug=$1 AND status='ACTIVE'",
        [slug],
      )
    ).rows[0];
    if (!c) return reply.code(404).send({});
    if (op === "view")
      return {
        name: c.display_name,
        report: await creatorStatement(c.id, c.creator_code, c.contact_phone),
      };
    if (op !== "join" || !/^\d{8}$/.test(key)) return reply.code(400).send({});
    const visit = await fixture.inject({
      method: "GET",
      url: "/api/public/creators/" + slug + "/visit?next=/founding-1000",
    });
    const token = visit.cookies.find(
      (x) => x.name === "pasalho_creator_referral",
    )?.value;
    assert(token);
    const {
      findOrCreateFirebaseGoogleCustomer,
    } = require("./services/firebaseCustomerIdentityService.ts");
    const { customerId } = await findOrCreateFirebaseGoogleCustomer(
      {
        emailVerified: true,
        email: "practice" + key + "@example.test",
        subject: "practice" + key,
      },
      token,
    );
    const phone = "97" + key;
    const signup = await fixture.inject({
      method: "POST",
      url: "/api/founders/join",
      cookies: { fixture: customerId },
      headers: { "x-csrf-token": "test" },
      payload: {
        mobile: phone,
        display_name: "Demo " + key.slice(-4),
        ward: "3",
      },
    });
    const pass = signup.json().member?.pass;
    assert(
      pass &&
        require("../../src/modules/membership/founder.ts").readFounderPass(
          pass,
          "+977" + phone,
        ).code === c.creator_code,
    );
    return { phone, pass };
  });
  await server.listen({ host: "127.0.0.1", port: 3877 });
  console.log("Practice website ready on loopback");
}
start().catch((e) => {
  console.error(e.name, e.code);
  process.exit(1);
});
