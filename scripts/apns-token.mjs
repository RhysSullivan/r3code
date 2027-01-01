// Prints a provider token for Apple's push service, good for an hour, and never the key itself.
// T3 runs it through a secret manager, so the key is in neither T3's memory nor that of the agents under
// it. See docs/operations/08_direct-push.md.
import * as NodeCrypto from "node:crypto";

const { APNS_TEAM_ID: iss, APNS_KEY_ID: kid, APNS_PRIVATE_KEY: pem } = process.env;
if (!iss || !kid || !pem) {
  console.error("APNS_TEAM_ID, APNS_KEY_ID and APNS_PRIVATE_KEY are required.");
  process.exit(1);
}
const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
const unsigned = `${encode({ alg: "ES256", kid })}.${encode({ iss, iat: Math.floor(Date.now() / 1000) })}`;
const signature = NodeCrypto.sign("sha256", Buffer.from(unsigned), {
  key: NodeCrypto.createPrivateKey(pem.replaceAll("\\n", "\n")),
  dsaEncoding: "ieee-p1363",
}).toString("base64url");
process.stdout.write(`${unsigned}.${signature}\n`);
