package main

// Uložené VPN profily.
//
//	profiles/<id>.conf[.dpapi]  každý profil zvlášť, chráněný stejně jako wgPath (protect)
//	profiles.json               názvy a který profil je vybraný (žádné klíče)
//	wg.conf[.dpapi]             kopie vybraného profilu – z ní se VPN spouští
//
// wg.conf je jediné, co znají starší verze pomocníka: po přechodu na starší verzi zůstane
// vybraný profil funkční a profil, který v ní někdo přidá, si reconcile() převezme.

import (
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"unicode"
)

const (
	maxProfiles = 50
	maxNameLen  = 60
)

type profileEntry struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

type profileIndex struct {
	Active   string         `json:"active"`
	Profiles []profileEntry `json:"profiles"`
}

// Profil v odpovědi pro prohlížeč (bez klíčů)
type profileInfo struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Endpoint string `json:"endpoint,omitempty"`
}

var profileID = regexp.MustCompile(`^[0-9a-f]{32}$`)

func profilesDir() string { return filepath.Join(dataDir, "profiles") }
func indexPath() string   { return filepath.Join(dataDir, "profiles.json") }

// Přípona podle wgPath: .conf (Linux), .conf.dpapi (Windows)
func profileExt() string { return strings.TrimPrefix(filepath.Base(wgPath), "wg") }

func profilePath(id string) string { return filepath.Join(profilesDir(), id+profileExt()) }

func (x *profileIndex) find(id string) int {
	for i, p := range x.Profiles {
		if p.ID == id {
			return i
		}
	}
	return -1
}

// Seznam podle profiles.json, srovnaný se soubory na disku: záznam bez souboru se vynechá,
// soubor bez záznamu (poškozený nebo chybějící profiles.json) se přidá bez názvu.
func readIndex() profileIndex {
	var stored, x profileIndex
	if data, err := os.ReadFile(indexPath()); err == nil {
		if json.Unmarshal(data, &stored) != nil {
			stored = profileIndex{}
		}
	}
	onDisk := map[string]bool{}
	files, _ := os.ReadDir(profilesDir())
	for _, f := range files {
		if id := strings.TrimSuffix(f.Name(), profileExt()); profileID.MatchString(id) && id != f.Name() {
			onDisk[id] = true
		}
	}
	for _, p := range stored.Profiles {
		if onDisk[p.ID] {
			x.Profiles = append(x.Profiles, p)
			delete(onDisk, p.ID)
		}
	}
	var rest []string
	for id := range onDisk {
		rest = append(rest, id)
	}
	sort.Strings(rest)
	for _, id := range rest {
		x.Profiles = append(x.Profiles, profileEntry{ID: id})
	}
	if x.find(stored.Active) >= 0 {
		x.Active = stored.Active
	}
	return x
}

func writeIndex(x profileIndex) error {
	data, err := json.MarshalIndent(x, "", "  ")
	if err != nil {
		return err
	}
	return writeFile(indexPath(), data)
}

func sameConf(a, b string) bool { return strings.TrimSpace(a) == strings.TrimSpace(b) }

// Najde uložený profil se stejným obsahem, jinak ""
func (x *profileIndex) match(conf string) string {
	for _, p := range x.Profiles {
		if c, err := loadFile(profilePath(p.ID)); err == nil && sameConf(c, conf) {
			return p.ID
		}
	}
	return ""
}

// Po spuštění: převzít profil z wg.conf (první spuštění po aktualizaci, nebo ho změnila
// starší verze) a dorovnat stav po přerušeném zápisu. Žádný profil nemaže.
func reconcile() error {
	x := readIndex()
	conf, err := loadProfile()
	if _, e := os.Stat(wgPath); os.IsNotExist(e) {
		if len(x.Profiles) == 0 {
			return nil
		}
		if x.Active == "" {
			x.Active = x.Profiles[0].ID
		}
		if conf, err = loadFile(profilePath(x.Active)); err != nil {
			return err
		}
		if err = saveProfile(conf); err != nil {
			return err
		}
		return writeIndex(x)
	}
	if err != nil {
		return err // nejde rozšifrovat – chybu ukáže stav, soubor zůstane
	}
	id := x.Active
	if c, e := loadFile(profilePath(id)); id == "" || e != nil || !sameConf(c, conf) {
		id = x.match(conf)
	}
	if id == "" {
		if id, err = x.add("", conf); err != nil {
			return err
		}
	} else if id == x.Active {
		return nil
	}
	x.Active = id
	return writeIndex(x)
}

func (x *profileIndex) add(name, conf string) (string, error) {
	if len(x.Profiles) >= maxProfiles {
		return "", fail("tooManyProfiles", "", "too many saved VPN profiles")
	}
	id, err := randomToken()
	if err != nil {
		return "", err
	}
	if err := saveFile(profilePath(id), conf); err != nil {
		return "", err
	}
	x.Profiles = append(x.Profiles, profileEntry{ID: id, Name: name})
	return id, nil
}

func cleanName(name string) string {
	name = strings.Map(func(r rune) rune {
		if unicode.IsControl(r) {
			return ' '
		}
		return r
	}, name)
	r := []rune(strings.Join(strings.Fields(name), " "))
	if len(r) > maxNameLen {
		r = r[:maxNameLen]
	}
	return strings.TrimSpace(string(r))
}

// Přidá profil a vybere ho. Stejný obsah podruhé nepřidá, jen vybere ten uložený.
func addProfile(name, conf string) error {
	if err := validate(conf); err != nil {
		return err
	}
	x := readIndex()
	name = cleanName(name)
	id := x.match(conf)
	if id == "" {
		var err error
		if id, err = x.add(name, conf); err != nil {
			return err
		}
	} else if name != "" {
		x.Profiles[x.find(id)].Name = name
	}
	return activate(x, id)
}

func selectProfile(id string) error {
	x := readIndex()
	if x.find(id) < 0 {
		return unknownProfile(id)
	}
	return activate(x, id)
}

// Vybraný profil → wg.conf. Běžící VPN s jiným profilem se zastaví.
func activate(x profileIndex, id string) error {
	conf, err := loadFile(profilePath(id))
	if err != nil {
		return err
	}
	if current, err := loadProfile(); err != nil || !sameConf(current, conf) {
		stop()
		if err := saveProfile(conf); err != nil {
			return err
		}
	}
	x.Active = id
	return writeIndex(x)
}

func renameProfile(id, name string) error {
	x := readIndex()
	i := x.find(id)
	if i < 0 {
		return unknownProfile(id)
	}
	x.Profiles[i].Name = cleanName(name)
	return writeIndex(x)
}

// Smaže profil. Když byl vybraný, VPN se zastaví a vybere se první zbylý (nespustí se).
func removeProfile(id string) error {
	x := readIndex()
	i := x.find(id)
	if i < 0 {
		return unknownProfile(id)
	}
	x.Profiles = append(x.Profiles[:i:i], x.Profiles[i+1:]...)
	if id == x.Active {
		stop()
		os.Remove(runPath)
		x.Active = ""
		if err := os.Remove(wgPath); err != nil && !os.IsNotExist(err) {
			return err
		}
	}
	if err := os.Remove(profilePath(id)); err != nil && !os.IsNotExist(err) {
		return err
	}
	if x.Active == "" && len(x.Profiles) > 0 {
		// nejde-li načíst, zůstane bez vybraného – uživatel vybere jiný
		if activate(x, x.Profiles[0].ID) == nil {
			return nil
		}
	}
	return writeIndex(x)
}

func unknownProfile(id string) error {
	return fail("unknownProfile", id, "unknown VPN profile "+id)
}

// Profily pro prohlížeč: název a adresa serveru, klíče nikdy
func listProfiles() ([]profileInfo, string) {
	x := readIndex()
	list := []profileInfo{}
	for _, p := range x.Profiles {
		info := profileInfo{ID: p.ID, Name: p.Name}
		if conf, err := loadFile(profilePath(p.ID)); err == nil {
			info.Endpoint = endpoint(conf)
		}
		list = append(list, info)
	}
	return list, x.Active
}
