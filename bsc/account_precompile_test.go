package runtime

// Runs pq-agent-wallets' compiled PQAgentAccount inside BSC's own EVM, with the BSC
// mainnet chain config plus PtolemyPQ scheduled (bnb-chain/bsc#3917), and calls
// validateUserOp as the EntryPoint would, with a signature from the repo's JS signer.
//
//   node scripts/precompile-account-vector.mjs > /tmp/vector.json
//   cp bsc/account_precompile_test.go <bsc checkout>/core/vm/runtime/
//   PQ_ACCOUNT_VECTOR=/tmp/vector.json go test ./core/vm/runtime -run TestPQAgentAccountPrecompilePath -v
//
// The account's Solidity fallback verifier is an address with no code, so a valid
// verdict can only come from the 0x71 precompile.

import (
	"encoding/json"
	"math/big"
	"os"
	"testing"

	"github.com/ethereum/go-ethereum/common"
	"github.com/ethereum/go-ethereum/core/state"
	"github.com/ethereum/go-ethereum/params"
)

type accountVector struct {
	EntryPoint             common.Address `json:"entryPoint"`
	InitCode               string         `json:"initCode"`
	ValidCalldata          string         `json:"validCalldata"`
	TamperedCalldata       string         `json:"tamperedCalldata"`
	PrecompileLiveCalldata string         `json:"precompileLiveCalldata"`
}

type accountResults struct {
	valid, tampered, live *big.Int
	validReverted         bool
	tamperedReverted      bool
	gasValid              uint64
}

func runAccount(t *testing.T, v accountVector, pqLive bool) accountResults {
	t.Helper()
	cfg := *params.BSCChainConfig
	activation := *cfg.JennerTime + 1
	cfg.PtolemyPQTime = &activation
	now := activation + 60
	if !pqLive {
		now = activation - 1
	}
	if err := cfg.CheckConfigForkOrder(); err != nil {
		t.Fatalf("fork order: %v", err)
	}
	number := big.NewInt(80_000_000)
	if got := cfg.Rules(number, false, now).IsPtolemyPQ; got != pqLive {
		t.Fatalf("IsPtolemyPQ = %v, want %v", got, pqLive)
	}
	statedb, _ := state.New(common.Hash{}, state.NewDatabaseForTesting())
	rc := &Config{
		ChainConfig: &cfg,
		BlockNumber: number,
		Time:        now,
		GasLimit:    30_000_000,
		Origin:      v.EntryPoint,
		State:       statedb,
	}
	_, account, _, err := Create(common.FromHex(v.InitCode), rc)
	if err != nil {
		t.Fatalf("deploy PQAgentAccount: %v", err)
	}
	call := func(data string) (*big.Int, uint64, error) {
		out, left, err := Call(account, common.FromHex(data), rc)
		return new(big.Int).SetBytes(out), rc.GasLimit - left, err
	}
	must := func(n *big.Int, _ uint64, err error) *big.Int {
		if err != nil {
			t.Fatalf("call: %v", err)
		}
		return n
	}
	var r accountResults
	var err2 error
	r.valid, r.gasValid, err2 = call(v.ValidCalldata)
	r.validReverted = err2 != nil
	r.tampered, _, err2 = call(v.TamperedCalldata)
	r.tamperedReverted = err2 != nil
	r.live = must(call(v.PrecompileLiveCalldata))
	return r
}

func TestPQAgentAccountPrecompilePath(t *testing.T) {
	raw, err := os.ReadFile(os.Getenv("PQ_ACCOUNT_VECTOR"))
	if err != nil {
		t.Skip("set PQ_ACCOUNT_VECTOR to the output of scripts/precompile-account-vector.mjs")
	}
	var v accountVector
	if err := json.Unmarshal(raw, &v); err != nil {
		t.Fatal(err)
	}

	on := runAccount(t, v, true)
	if on.validReverted {
		t.Fatal("validateUserOp reverted with PtolemyPQ active")
	}
	if on.live.Sign() != 1 {
		t.Fatal("precompileLive() should be true once PtolemyPQ is active")
	}
	if on.valid.Sign() != 0 {
		t.Fatalf("valid ML-DSA-44 signature rejected through 0x71: validationData=%v", on.valid)
	}
	if on.tamperedReverted || on.tampered.Cmp(big.NewInt(1)) != 0 {
		t.Fatalf("tampered signature not rejected: validationData=%v", on.tampered)
	}
	t.Logf("PtolemyPQ active: accepted via 0x71 (validateUserOp used %d gas), tampered signature rejected", on.gasValid)

	off := runAccount(t, v, false)
	if off.live.Sign() != 0 {
		t.Fatal("precompileLive() should be false before PtolemyPQ")
	}
	// With no code at the fallback verifier, Solidity's call fails while decoding the empty
	// return value, in the caller, so validateUserOp reverts (EntryPoint: AA23) instead of
	// returning 1 (AA24). Either way the operation is refused. On a real deployment the
	// verifier always has code (the factory bakes in the deterministic MLDSA44Verifier).
	if !off.validReverted && off.valid.Sign() == 0 {
		t.Fatal("before PtolemyPQ the signature was accepted without any verifier")
	}
	if !off.tamperedReverted && off.tampered.Sign() == 0 {
		t.Fatal("before PtolemyPQ a tampered signature was accepted")
	}
	t.Logf("before PtolemyPQ: 0x71 is empty, the account falls back to its Solidity verifier (code-less here) and refuses (reverted=%v)", off.validReverted)
}
