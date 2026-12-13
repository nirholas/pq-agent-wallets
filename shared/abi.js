// ABIs for the contracts in contracts/src, written by hand so the browser bundle
// does not ship compiler artifacts. scripts/check-abi.mjs compares them with
// forge's output.

export const factoryAbi = [
  {
    type: "function", name: "createAccount", stateMutability: "nonpayable",
    inputs: [
      { name: "publicKey", type: "bytes" },
      { name: "blob", type: "bytes" },
      { name: "salt", type: "bytes32" },
      { name: "name", type: "string" },
    ],
    outputs: [{ name: "account", type: "address" }],
  },
  {
    type: "function", name: "getAddress", stateMutability: "view",
    inputs: [
      { name: "ownerKeyHash", type: "bytes32" },
      { name: "pkBlob", type: "address" },
      { name: "salt", type: "bytes32" },
    ],
    outputs: [{ name: "", type: "address" }],
  },
  {
    type: "function", name: "blobAddress", stateMutability: "view",
    inputs: [{ name: "blob", type: "bytes" }],
    outputs: [{ name: "", type: "address" }],
  },
  {
    type: "function", name: "isNonDegenerate", stateMutability: "pure",
    inputs: [{ name: "publicKey", type: "bytes" }],
    outputs: [{ name: "", type: "bool" }],
  },
  { type: "function", name: "entryPoint", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "address" }] },
  { type: "function", name: "verifier", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "address" }] },
  { type: "function", name: "senderCreator", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "address" }] },
  {
    type: "event", name: "AgentDeployed", anonymous: false,
    inputs: [
      { name: "account", type: "address", indexed: true },
      { name: "ownerKeyHash", type: "bytes32", indexed: true },
      { name: "pkBlob", type: "address", indexed: false },
      { name: "name", type: "string", indexed: false },
      { name: "publicKey", type: "bytes", indexed: false },
    ],
  },
  { type: "error", name: "OnlySenderCreator", inputs: [] },
  { type: "error", name: "BadPublicKey", inputs: [] },
  { type: "error", name: "DegenerateKey", inputs: [] },
  { type: "error", name: "BadBlob", inputs: [] },
  { type: "error", name: "BadName", inputs: [] },
  { type: "error", name: "BlobDeployFailed", inputs: [] },
];

export const accountAbi = [
  {
    type: "function", name: "execute", stateMutability: "nonpayable",
    inputs: [
      { name: "target", type: "address" },
      { name: "value", type: "uint256" },
      { name: "data", type: "bytes" },
    ],
    outputs: [],
  },
  {
    type: "function", name: "executeBatch", stateMutability: "nonpayable",
    inputs: [{
      name: "calls", type: "tuple[]",
      components: [
        { name: "target", type: "address" },
        { name: "value", type: "uint256" },
        { name: "data", type: "bytes" },
      ],
    }],
    outputs: [],
  },
  {
    type: "function", name: "isValidSignature", stateMutability: "view",
    inputs: [{ name: "hash", type: "bytes32" }, { name: "signature", type: "bytes" }],
    outputs: [{ name: "", type: "bytes4" }],
  },
  {
    type: "function", name: "erc1271Digest", stateMutability: "view",
    inputs: [{ name: "hash", type: "bytes32" }],
    outputs: [{ name: "", type: "bytes32" }],
  },
  { type: "function", name: "precompileLive", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "bool" }] },
  { type: "function", name: "entryPoint", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "address" }] },
  { type: "function", name: "fallbackVerifier", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "address" }] },
  { type: "function", name: "ownerKeyHash", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "bytes32" }] },
  { type: "function", name: "pkBlob", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "address" }] },
  { type: "error", name: "OnlyEntryPoint", inputs: [] },
  { type: "error", name: "PrefundFailed", inputs: [] },
  { type: "error", name: "CallFailed", inputs: [{ name: "index", type: "uint256" }, { name: "reason", type: "bytes" }] },
];
