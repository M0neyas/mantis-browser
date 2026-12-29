package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
)

const wireproxyName = "wireproxy"

var (
	dataDir = filepath.Join(dataHome(), "mantis", "vpn")
	wgPath  = filepath.Join(dataDir, "wg.conf")
	// na Linuxu žádná starší verze s jiným umístěním nebyla
	legacyDir = ""
)

func dataHome() string {
	if dir := os.Getenv("XDG_DATA_HOME"); filepath.IsAbs(dir) {
		return dir
	}
	return filepath.Join(os.Getenv("HOME"), ".local", "share")
}

// wireproxy skončí i tehdy, když pomocníka někdo zabije
func prepareCmd(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{Pdeathsig: syscall.SIGKILL}
}

// Obdoba DPAPI na Linuxu není: profil chrání jen práva souboru (0600 ve složce 0700),
// stejně jako ~/.ssh nebo konfigurace wg-quick.
func protect(plain []byte) ([]byte, error) { return plain, nil }

func unprotect(enc []byte) ([]byte, error) { return enc, nil }
