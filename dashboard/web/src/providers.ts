/** Object storage services: how to get from what their console shows to an endpoint and a region. */
export interface Provider {
  id: string;
  label: string;
  /** What to ask for when the endpoint can be worked out from one value. */
  field?: { label: string; placeholder: string; hint: string };
  endpoint?: (value: string) => string;
  /** The region to sign with; by default the value itself. */
  region?: string;
  help: string;
}

export const PROVIDERS: Provider[] = [
  {
    id: "aws", label: "AWS S3",
    field: { label: "Region", placeholder: "eu-west-1", hint: "The region of the bucket, shown next to its name in the S3 console." },
    endpoint: (region) => `https://s3.${region}.amazonaws.com`,
    help: "Use an IAM access key that may list the bucket, put, get and delete objects in it, and abort multipart uploads (large backups go up in parts)."
  },
  {
    id: "r2", label: "Cloudflare R2",
    field: { label: "Account ID", placeholder: "32 letters and digits", hint: "Shown on the R2 overview page of the Cloudflare dashboard." },
    endpoint: (account) => `https://${account}.r2.cloudflarestorage.com`,
    region: "auto",
    help: "Create an R2 API token with “Object Read & Write” for this bucket. It shows an access key ID and a secret."
  },
  {
    id: "b2", label: "Backblaze B2",
    field: { label: "Region", placeholder: "us-west-004", hint: "The middle part of the bucket's endpoint: s3.us-west-004.backblazeb2.com." },
    endpoint: (region) => `https://s3.${region}.backblazeb2.com`,
    help: "Use an application key: its keyID is the access key ID. The master key doesn't work here."
  },
  {
    id: "spaces", label: "DigitalOcean Spaces",
    field: { label: "Region", placeholder: "fra1", hint: "The short name in the Space's address, such as fra1 or nyc3." },
    endpoint: (region) => `https://${region}.digitaloceanspaces.com`,
    help: "Create a Spaces access key on the API page of the DigitalOcean console."
  },
  {
    id: "wasabi", label: "Wasabi",
    field: { label: "Region", placeholder: "eu-central-1", hint: "The region you chose when you created the bucket." },
    endpoint: (region) => `https://s3.${region}.wasabisys.com`,
    help: "Create an access key under Access Keys in the Wasabi console."
  },
  { id: "other", label: "MinIO or another S3-compatible service", help: "Any service that speaks the S3 protocol works. Use its address without the bucket name." }
];

const PATTERNS: Record<string, RegExp> = {
  aws: /^https:\/\/s3\.([a-z0-9-]+)\.amazonaws\.com$/,
  r2: /^https:\/\/([a-z0-9]+)\.r2\.cloudflarestorage\.com$/,
  b2: /^https:\/\/s3\.([a-z0-9-]+)\.backblazeb2\.com$/,
  spaces: /^https:\/\/([a-z0-9-]+)\.digitaloceanspaces\.com$/,
  wasabi: /^https:\/\/s3\.([a-z0-9-]+)\.wasabisys\.com$/
};

/** The service an endpoint belongs to, with the value to show in its form. */
export function providerOf(endpoint: string): { provider: Provider; value: string } {
  for (const provider of PROVIDERS) {
    const value = PATTERNS[provider.id]?.exec(endpoint)?.[1];
    if (value) return { provider, value };
  }
  return { provider: PROVIDERS.at(-1)!, value: "" };
}
