package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func conf(host string) string {
	return "[Interface]\nPrivateKey = SECRET-" + host + "\nDNS = 10.0.0.1\n\n[Peer]\nPublicKey = x\nEndpoint = " + host + ":51820\n"
}

func setup(t *testing.T) {
	t.Helper()
	dataDir = filepath.Join(t.TempDir(), "vpn")
	wgPath = filepath.Join(dataDir, "wg.conf")
	runPath = filepath.Join(dataDir, "wireproxy.conf")
	legacyDir = ""
}

func must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func active(t *testing.T) string {
	t.Helper()
	c, err := loadProfile()
	must(t, err)
	return endpoint(c)
}

func names() string {
	list, _ := listProfiles()
	var out []string
	for _, p := range list {
		out = append(out, p.Name+"="+p.Endpoint)
	}
	return strings.Join(out, ",")
}

func TestAddSelectRemove(t *testing.T) {
	setup(t)
	must(t, addProfile("  Domov\n ", conf("home")))
	must(t, addProfile("Mullvad", conf("mull")))
	if got := names(); got != "Domov=home:51820,Mullvad=mull:51820" {
		t.Fatal(got)
	}
	if active(t) != "mull:51820" {
		t.Fatal("nový profil má být vybraný")
	}
	list, _ := listProfiles()
	home, mull := list[0].ID, list[1].ID
	must(t, selectProfile(home))
	if _, id := listProfiles(); id != home || active(t) != "home:51820" {
		t.Fatal("výběr nefunguje")
	}
	must(t, renameProfile(mull, "Práce"))
	must(t, removeProfile(home))
	if _, id := listProfiles(); id != mull || active(t) != "mull:51820" || names() != "Práce=mull:51820" {
		t.Fatal("po smazání vybraného se má vybrat zbylý", names())
	}
	must(t, removeProfile(mull))
	if _, err := os.Stat(wgPath); !os.IsNotExist(err) {
		t.Fatal("wg.conf měl zmizet s posledním profilem")
	}
	if files, _ := os.ReadDir(profilesDir()); len(files) != 0 {
		t.Fatal("na disku zůstal smazaný profil")
	}
	if s := handle(request{Cmd: "status"}); s.HasProfile || !s.OK || len(s.Profiles) != 0 {
		t.Fatalf("%+v", s)
	}
}

func TestDuplicateIsNotAdded(t *testing.T) {
	setup(t)
	must(t, addProfile("A", conf("a")))
	must(t, addProfile("B", conf("b")))
	must(t, addProfile("", conf("a")+"\n\n"))
	if names() != "A=a:51820,B=b:51820" || active(t) != "a:51820" {
		t.Fatal(names())
	}
}

func TestUpgradeAndOlderVersion(t *testing.T) {
	setup(t)
	must(t, saveProfile(conf("old"))) // jediný profil od starší verze
	must(t, reconcile())
	must(t, reconcile())
	if names() != "=old:51820" {
		t.Fatal(names())
	}
	must(t, addProfile("Nový", conf("new")))
	must(t, saveProfile(conf("third"))) // starší verze přepsala wg.conf
	must(t, reconcile())
	if names() != "=old:51820,Nový=new:51820,=third:51820" || active(t) != "third:51820" {
		t.Fatal(names())
	}
	must(t, saveProfile(conf("old"))) // a potom zpátky na uložený
	must(t, reconcile())
	if list, id := listProfiles(); len(list) != 3 || id != list[0].ID {
		t.Fatal(names(), id)
	}
}

func TestDamagedFiles(t *testing.T) {
	setup(t)
	must(t, addProfile("A", conf("a")))
	must(t, addProfile("B", conf("b")))
	must(t, os.WriteFile(indexPath(), []byte("{rozbité"), 0o600))
	must(t, reconcile())
	if list, id := listProfiles(); len(list) != 2 || id == "" || active(t) != "b:51820" {
		t.Fatal(names(), id)
	}
	must(t, os.Remove(wgPath))
	must(t, reconcile())
	if active(t) != "b:51820" {
		t.Fatal("wg.conf se má obnovit z vybraného profilu")
	}
}

func TestBadInput(t *testing.T) {
	setup(t)
	must(t, addProfile("A", conf("a")))
	outside := filepath.Join(dataDir, "cizi.conf")
	must(t, os.WriteFile(outside, []byte("x"), 0o600))
	for _, id := range []string{"", "../cizi", "../wg", strings.Repeat("0", 32)} {
		for _, cmd := range []string{"selectProfile", "renameProfile", "removeProfile"} {
			if s := handle(request{Cmd: cmd, ID: id}); s.OK || s.ErrorCode != "unknownProfile" {
				t.Fatalf("%s %q: %+v", cmd, id, s)
			}
		}
	}
	if _, err := os.Stat(outside); err != nil || active(t) != "a:51820" {
		t.Fatal("neplatné id změnilo soubory")
	}
	if s := handle(request{Cmd: "setProfile", Conf: "remote x"}); s.OK || s.ErrorCode != "invalidProfile" || len(s.Profiles) != 1 {
		t.Fatalf("%+v", s)
	}
	if n := cleanName(strings.Repeat("ž", 100)); len([]rune(n)) != maxNameLen {
		t.Fatal(n)
	}
}

func TestSecretsStayPrivate(t *testing.T) {
	setup(t)
	must(t, addProfile("A", conf("a")))
	s := handle(request{Cmd: "status"})
	if strings.Contains(s.Profiles[0].Name+s.Profiles[0].Endpoint+s.Endpoint, "SECRET") {
		t.Fatal("klíč v odpovědi")
	}
	if data, _ := os.ReadFile(indexPath()); strings.Contains(string(data), "SECRET") {
		t.Fatal("klíč v profiles.json")
	}
	filepath.Walk(dataDir, func(p string, i os.FileInfo, err error) error {
		must(t, err)
		if want := map[bool]os.FileMode{true: 0o700, false: 0o600}[i.IsDir()]; i.Mode().Perm() != want {
			t.Errorf("%s má práva %v", p, i.Mode().Perm())
		}
		return nil
	})
}
