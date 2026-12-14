// JSON API of fixture site "a": the baseline contract.
export default {
  "/api/users": () => ({
    status: 200,
    body: {
      users: [
        { id: 1, name: "Ada Lovelace", email: "ada@acme.test", role: "admin" },
        { id: 2, name: "Grace Hopper", email: "grace@acme.test", role: "admin" },
        { id: 3, name: "Linus Torvalds", email: "linus@acme.test", role: "viewer" },
      ],
      total: 3,
    },
  }),
  "/api/stats": () => ({ status: 200, body: { users: 3, active: 2, uptime: 4242 } }),
  "/api/experiment": (req, url) => ({
    status: 200,
    body: { variant: url.searchParams.get("gbxp") ?? null, header: req.headers["x-experiment"] ?? null },
  }),
};
