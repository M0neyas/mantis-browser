package main

import (
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
	"unsafe"
)

const (
	wireproxyName  = "wireproxy.exe"
	createNoWindow = 0x08000000
)

var (
	dataDir = filepath.Join(os.Getenv("LOCALAPPDATA"), "mantis", "vpn")
	wgPath  = filepath.Join(dataDir, "wg.conf.dpapi")
	// sestavení 1–2 ukládala profil nešifrovaně do Roaming
	legacyDir = filepath.Join(os.Getenv("APPDATA"), "mantis", "vpn")
)

func prepareCmd(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: createNoWindow}
}

// ---------- Šifrování profilu (Windows DPAPI) ----------

var (
	crypt32           = syscall.NewLazyDLL("crypt32.dll")
	kernel32          = syscall.NewLazyDLL("kernel32.dll")
	procProtectData   = crypt32.NewProc("CryptProtectData")
	procUnprotectData = crypt32.NewProc("CryptUnprotectData")
	procLocalFree     = kernel32.NewProc("LocalFree")
	dpapiEntropy      = []byte("cz.mantis.vpn")
)

const cryptprotectUIForbidden = 0x1

type dataBlob struct {
	size uint32
	data *byte
}

func newBlob(b []byte) *dataBlob {
	if len(b) == 0 {
		return &dataBlob{}
	}
	return &dataBlob{size: uint32(len(b)), data: &b[0]}
}

// CryptProtectData i CryptUnprotectData mají stejné parametry:
// (vstup, popis, entropie, rezervováno, výzva, příznaky, výstup)
func dpapi(proc *syscall.LazyProc, in []byte) ([]byte, error) {
	if len(in) == 0 {
		return nil, errors.New("empty data")
	}
	var out dataBlob
	r, _, err := proc.Call(
		uintptr(unsafe.Pointer(newBlob(in))), 0,
		uintptr(unsafe.Pointer(newBlob(dpapiEntropy))), 0, 0,
		cryptprotectUIForbidden, uintptr(unsafe.Pointer(&out)))
	if r == 0 {
		return nil, err
	}
	defer procLocalFree.Call(uintptr(unsafe.Pointer(out.data)))
	return append([]byte(nil), unsafe.Slice(out.data, out.size)...), nil
}

func protect(plain []byte) ([]byte, error) { return dpapi(procProtectData, plain) }

func unprotect(enc []byte) ([]byte, error) { return dpapi(procUnprotectData, enc) }
