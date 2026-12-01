(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.SSDiskDBSearch = factory();
  }
})(typeof globalThis === "object" ? globalThis : this, function () {
  "use strict";

  const synonyms = {
    ttl: ["expiry", "expire", "expiration", "lifetime"],
    expire: ["ttl", "expiry", "expiration"],
    expiration: ["ttl", "expire", "expiry"],
    expiry: ["ttl", "expire", "expiration"],
    publish: ["pubsub", "message", "channel"],
    subscribe: ["pubsub", "subscriber", "message", "channel"],
    pubsub: ["publish", "subscribe", "messaging"],
    grpc: ["remote", "rpc", "connect"],
    connection: ["connect", "client", "setup"],
    https: ["tls", "ssl", "certificate"],
    ssl: ["tls", "https", "certificate"],
    tls: ["https", "ssl", "certificate"],
    install: ["setup", "getting", "npm"],
    store: ["save", "persist", "write"],
    json: ["document", "object"],
    redis: ["alternative", "replacement", "resp"],
    alternative: ["redis", "replacement"],
    replacement: ["redis", "alternative"],
    cache: ["caching", "response", "ttl"],
    caching: ["cache", "response", "ttl"],
    response: ["api", "cache"],
    message: ["publish", "subscribe", "pubsub"]
  };

  const stopWords = new Set(["a", "an", "and", "for", "how", "in", "is", "of", "on", "the", "to", "use", "with"]);

  function normalize(value) {
    return String(value || "")
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
  }

  function tokens(value) {
    return normalize(value).split(/\s+/).filter(Boolean);
  }

  function fieldScore(text, term) {
    const value = normalize(text);
    if (!value) return 0;
    if (value.includes(term)) return term.length > 2 ? 2 : 1;
    return 0;
  }

  function searchDocuments(index, query, limit = 8) {
    const normalizedQuery = normalize(query);
    if (!normalizedQuery) return [];
    const queryTerms = tokens(normalizedQuery).filter(term => !stopWords.has(term));
    if (!queryTerms.length) return [];

    return index.map((document, order) => {
      const title = document.title || "";
      const description = document.description || "";
      const keywords = (document.keywords || []).join(" ");
      const headings = document.headings || [];
      const content = document.content || "";
      const titleText = normalize(title);
      const keywordText = normalize(keywords);
      const descriptionText = normalize(description);
      const headingText = normalize(headings.map(heading => heading.title).join(" "));
      let score = titleText.includes(normalizedQuery) ? 55 : 0;
      if (keywordText.includes(normalizedQuery)) score += 28;
      if (descriptionText.includes(normalizedQuery)) score += 16;
      let matchedTerms = 0;
      let titleTerms = 0;
      for (const term of queryTerms) {
        const expanded = [term, ...(synonyms[term] || [])];
        const weight = (text, candidate, factor) => fieldScore(text, candidate) * factor;
        const original = Math.max(
          weight(title, term, 12),
          weight(keywords, term, 8),
          weight(description, term, 4),
          weight(headingText, term, 3),
          weight(content, term, 1)
        );
        const synonym = Math.max(0, ...expanded.slice(1).map(candidate => Math.max(
          weight(title, candidate, 7),
          weight(keywords, candidate, 4),
          weight(description, candidate, 2),
          weight(headingText, candidate, 2),
          weight(content, candidate, 1)
        )));
        const best = Math.max(original, synonym);
        if (best) {
          score += best;
          matchedTerms++;
        }
        if (original >= 12 || expanded.slice(1).some(candidate => fieldScore(title, candidate) > 0)) titleTerms++;
      }
      if (queryTerms.length > 1 && matchedTerms === queryTerms.length) score += 5;
      if (queryTerms.length > 1 && titleTerms === queryTerms.length) score += 22;

      let bestHeading;
      let headingScore = 0;
      for (const heading of headings) {
        const current = queryTerms.reduce((total, term) => total + fieldScore(heading.title, term), 0);
        if (current > headingScore) {
          headingScore = current;
          bestHeading = heading;
        }
      }

      return {
        ...document,
        score,
        order,
        url: document.url.includes("#") || !bestHeading || headingScore < Math.min(2, queryTerms.length)
          ? document.url
          : `${document.url}#${bestHeading.id}`,
        excerpt: bestHeading?.title || description
      };
    }).filter(result => result.score > 0)
      .sort((left, right) => right.score - left.score || left.order - right.order)
      .slice(0, Math.max(1, limit));
  }

  return { normalize, searchDocuments, tokens };
});
