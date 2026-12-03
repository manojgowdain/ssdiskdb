const cases = [
  ["how to set ttl", "/guides/how-to-set-ttl-in-ssdiskdb/"],
  ["ssdiskdb expiration", "/features/ttl-expiration/", 3],
  ["publish message", "/guides/how-to-use-pubsub/"],
  ["subscribe message", "/guides/how-to-use-pubsub/"],
  ["grpc connection", "/guides/how-to-connect-ssdiskdb-using-grpc/", 2],
  ["enable https", "/guides/how-to-enable-tls/"],
  ["install ssdiskdb", "/guides/how-to-install-ssdiskdb/"],
  ["store json", "/guides/how-to-store-json/"],
  ["redis alternative", "/use-cases/redis-alternative/"],
  ["cache api response", "/guides/how-to-use-ssdiskdb-as-cache/"]
];

function validateSearchQueries(index, searchDocuments) {
  for (const [query, expectedPath, maxRank = 1] of cases) {
    const results = searchDocuments(index, query, 5);
    const rank = results.findIndex(result => result.url.startsWith(expectedPath));
    if (rank < 0 || rank >= maxRank) {
      throw new Error(`Search query "${query}" should rank ${expectedPath} in the top ${maxRank}; got ${results.map(result => result.url).join(", ") || "no results"}`);
    }
  }
}

module.exports = { cases, validateSearchQueries };
