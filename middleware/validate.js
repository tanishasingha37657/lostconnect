function validateRequest(schemas) {
  return (req, res, next) => {
    const validated = {};
    for (const [source, schema] of Object.entries(schemas)) {
      const result = schema.safeParse(req[source]);
      if (!result.success) {
        return res.status(400).json({ error: 'Request validation failed.' });
      }
      validated[source] = result.data;
    }
    req.validated = validated;
    return next();
  };
}

module.exports = { validateRequest };
