// JSON API of fixture site "b": email removed (field-removed), volatile updatedAt (ignored
// via ignore.apiFields), /api/stats answers 500.
export default {
  "/api/users": () => ({
    status: 200,
    body: {
      users: [
        { id: 1, name: "Ada Lovelace", role: "admin", updatedAt: Date.now() },
        { id: 2, name: "Grace Hopper", role: "admin", updatedAt: Date.now() },
        { id: 3, name: "Linus Torvalds", role: "viewer", updatedAt: Date.now() },
      ],
      total: 3,
    },
  }),
  "/api/stats": () => ({ status: 500, body: { error: "stats unavailable" } }),
  "/api/experiment": (req, url) => ({
    status: 200,
    body: { variant: url.searchParams.get("gbxp") ?? null, header: req.headers["x-experiment"] ?? null },
  }),
};
