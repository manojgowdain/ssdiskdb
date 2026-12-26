/** For the Redis-style methods that need a session, which gRPC and HTTP calls do not have. */
export function noTransactions(method: string): never {
  throw new Error(`${method}() is not available in this client. Use atomic() to change several keys together, or a Redis library on the server's Redis port for MULTI/EXEC.`);
}

export function noPubSubInspection(method: string): never {
  throw new Error(`${method}() is not available in this client. Use PUBSUB with a Redis library on the server's Redis port.`);
}
