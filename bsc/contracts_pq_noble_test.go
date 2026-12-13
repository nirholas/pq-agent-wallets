package vm

import (
	"os"
	"strings"
	"testing"

	"github.com/ethereum/go-ethereum/common"
)

// Verifies an input produced by pq-agent-wallets' JS signer (@noble/post-quantum).
func TestMLDSA44NobleVector(t *testing.T) {
	raw, err := os.ReadFile(os.Getenv("PQ_VECTOR"))
	if err != nil {
		t.Fatal(err)
	}
	input := common.FromHex(strings.TrimSpace(string(raw)))
	p := &mlDSA44Verify{}
	out, err := p.Run(input)
	if err != nil || common.BytesToHash(out) != common.BigToHash(common.Big1) {
		t.Fatalf("noble signature rejected: out=%x err=%v", out, err)
	}
	input[1312+5] ^= 1 // change the message
	if out, _ := p.Run(input); common.BytesToHash(out) != (common.Hash{}) {
		t.Fatal("tampered message accepted")
	}
	t.Logf("BEP-736 0x71 accepts the noble ML-DSA-44 signature (%d-byte input, %d gas)", len(raw)/2, p.RequiredGas(input))
}
