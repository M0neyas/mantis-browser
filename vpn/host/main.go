// mantis-vpn – pomocník pro VPN tlačítko Mantis Browseru (native messaging host).
// Funguje s libovolným standardním profilem WireGuard (.conf) – PiVPN,
// komerční poskytovatelé, vlastní server. Jiné protokoly (OpenVPN…) ne.
//
// Prohlížeč ho spustí, když rozšíření Mantis otevře spojení, a ukončí ho
// se zavřením prohlížeče. Pomocník:
//   - uloží WireGuard profil z okna VPN do %LOCALAPPDATA%\mantis\vpn\wg.conf.dpapi
//     (Linux: ~/.local/share/mantis/vpn/wg.conf); víc profilů viz profiles.go
//   - spustí/zastaví wireproxy (WireGuard → SOCKS5 proxy na 127.0.0.1:25344)
//   - hlásí stav (profil, běží, tunel odpovídá)
//
// Bezpečnost:
//   - Klíče z profilu nikdy neposílá zpět do prohlížeče.
//   - Profil je zašifrovaný přes Windows DPAPI (rozšifruje ho jen stejný uživatel na
//     stejném počítači) a leží v Local, ne v Roaming – ten se na firemních počítačích
//     kopíruje na server a berou ho zálohy. wireproxy potřebuje konfiguraci jako soubor:
//     ten vzniká jen na dobu spuštění a hned potom se smaže.
//   - Na Linuxu profil chrání práva souboru (0600), viz platform_linux.go.
//   - SOCKS5 proxy chrání náhodné jméno a heslo vygenerované při každém spuštění
//     (dostane je jen rozšíření Mantis) – tunel nemůže použít jiný program.
//   - Informační HTTP rozhraní wireproxy (-i) se nespouští (prozrazovalo by
//     adresu serveru a statistiky; bez kontroly Host by šlo číst přes DNS rebinding).
//     Stav tunelu se zjišťuje spojením přes proxy skrz tunel.
//
// Protokol: zprávy JSON s 4bajtovou délkou (little-endian) na stdin/stdout.
package main

import (
	"bufio"
	"crypto/rand"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	socksAddr     = "127.0.0.1:25344"
	fallbackProbe = "1.1.1.1:443" // když profil nemá DNS server
)

type request struct {
	Cmd  string `json:"cmd"`
	Conf string `json:"conf,omitempty"`
	ID   string `json:"id,omitempty"`
	Name string `json:"name,omitempty"`
}

type status struct {
	OK         bool          `json:"ok"`
	Error      string        `json:"error,omitempty"`
	ErrorCode  string        `json:"errorCode,omitempty"` // text v jazyce prohlížeče dohledá vpn.js (vpnErr_<kód>)
	ErrorArg   string        `json:"errorArg,omitempty"`
	HasProfile bool          `json:"hasProfile"`
	Endpoint   string        `json:"endpoint,omitempty"`
	Active     string        `json:"active,omitempty"` // id vybraného profilu
	Profiles   []profileInfo `json:"profiles"`
	Running    bool          `json:"running"`
	Connected  bool          `json:"connected"`
	Proxy      string        `json:"proxy"`
	SocksUser  string        `json:"socksUser,omitempty"`
	SocksPass  string        `json:"socksPass,omitempty"`
}

// Chyba pro uživatele: kód (+ hodnota) přeloží rozšíření, text je anglická záloha
type vpnError struct {
	code, arg, text string
}

func (e *vpnError) Error() string { return e.text }

func fail(code, arg, text string) error { return &vpnError{code, arg, text} }

var (
	mu        sync.Mutex
	proc      *exec.Cmd
	exited    chan struct{}
	socksUser string
	socksPass string
	probeAddr = fallbackProbe
	runPath   = filepath.Join(dataDir, "wireproxy.conf")

	// zavře se, když na právě zpracovávaný požadavek nemá cenu čekat (queue.go)
	cancelled <-chan struct{}
)

// ---------- Uložený profil (protect/unprotect: platform_*.go) ----------

// Vybraný profil (wgPath); všechny uložené spravuje profiles.go
func loadProfile() (string, error) { return loadFile(wgPath) }

func saveProfile(conf string) error { return saveFile(wgPath, conf) }

func loadFile(path string) (string, error) {
	enc, err := os.ReadFile(path)
	if err != nil {
		return "", fail("noProfile", "", "no VPN profile is saved")
	}
	plain, err := unprotect(enc)
	if err != nil {
		return "", fail("profileDecrypt", "", "the VPN profile cannot be decrypted (different user or computer?) - add it again")
	}
	return string(plain), nil
}

func saveFile(path, conf string) error {
	enc, err := protect([]byte(conf))
	if err != nil {
		return fail("profileEncrypt", err.Error(), "the VPN profile could not be encrypted: "+err.Error())
	}
	return writeFile(path, enc)
}

// Zápis přes dočasný soubor: při pádu zůstane celý starý, nebo celý nový
func writeFile(path string, data []byte) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	tmp := path + ".part"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

// Nešifrovaný profil ze starší verze → zašifrovat do nového místa, starý smazat.
// Když zašifrování selže, starý soubor zůstane a zkusí se to příště.
func migrate() {
	if legacyDir == "" {
		return
	}
	old := filepath.Join(legacyDir, "wg.conf")
	if data, err := os.ReadFile(old); err == nil {
		if _, e := os.Stat(wgPath); os.IsNotExist(e) {
			if saveProfile(string(data)) != nil {
				return
			}
		}
		os.Remove(old)
	}
	os.Remove(filepath.Join(legacyDir, "wireproxy.conf"))
	os.Remove(legacyDir) // jen složka vpn, a jen když je prázdná (profil prohlížeče je o úroveň výš)
}

// Řádky wg-quick, kterým wireproxy nerozumí (skripty, směrování systému),
// a CheckAlive (stav tunelu zjišťujeme sami)
var unsupported = regexp.MustCompile(`(?i)^\s*(PostUp|PostDown|PreUp|PreDown|Table|SaveConfig|FwMark|CheckAlive|CheckAliveInterval)\s*=`)
var endpointRe = regexp.MustCompile(`(?im)^\s*Endpoint\s*=\s*(\S+)`)
var dnsRe = regexp.MustCompile(`(?im)^\s*DNS\s*=\s*(.+)$`)

func validate(conf string) error {
	lower := strings.ToLower(conf)
	for _, need := range []string{"[interface]", "privatekey", "[peer]", "publickey", "endpoint"} {
		if !strings.Contains(lower, need) {
			return fail("invalidProfile", need, "not a valid WireGuard configuration (missing "+need+"); only WireGuard is supported")
		}
	}
	return nil
}

func endpoint(conf string) string {
	if m := endpointRe.FindStringSubmatch(conf); m != nil {
		return m[1]
	}
	return ""
}

// Cíl kontroly tunelu: první IPv4 DNS server z profilu (TCP 53 – odpovídá i přes
// tunel jen do domácí sítě), jinak 1.1.1.1:443
func probeTarget(conf string) string {
	if m := dnsRe.FindStringSubmatch(conf); m != nil {
		for _, part := range strings.Split(m[1], ",") {
			if ip := net.ParseIP(strings.TrimSpace(part)); ip != nil && ip.To4() != nil {
				return net.JoinHostPort(ip.String(), "53")
			}
		}
	}
	return fallbackProbe
}

func randomToken() (string, error) {
	b := make([]byte, 16)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return hex.EncodeToString(b), nil
}

// Konfigurace pro wireproxy: profil bez nepodporovaných řádků
// a SOCKS5 proxy s jednorázovým jménem a heslem.
func runConfig(conf, user, pass string) string {
	var out []string
	for _, line := range strings.Split(strings.ReplaceAll(conf, "\r\n", "\n"), "\n") {
		if !unsupported.MatchString(line) {
			out = append(out, line)
		}
	}
	out = append(out, "", "[Socks5]", "BindAddress = "+socksAddr,
		"Username = "+user, "Password = "+pass, "")
	return strings.Join(out, "\n")
}

func running() bool {
	if proc == nil {
		return false
	}
	select {
	case <-exited:
		return false
	default:
		return true
	}
}

// Tunel odpovídá = přes proxy (se jménem a heslem) jde navázat TCP spojení skrz
// WireGuard na DNS server z profilu, případně na 1.1.1.1:443 (některé DNS servery
// TCP nepřijímají). wireproxy potvrdí CONNECT až po spojení s cílem.
// Oba cíle najednou: u mrtvého tunelu se čeká jen jednou.
func connected() bool {
	if socksUser == "" {
		return false
	}
	targets := []string{probeAddr}
	if probeAddr != fallbackProbe {
		targets = append(targets, fallbackProbe)
	}
	stopProbes := make(chan struct{})
	defer close(stopProbes)
	results := make(chan bool, len(targets))
	for _, target := range targets {
		go func(target, user, pass string) { results <- probe(target, user, pass, stopProbes) }(target, socksUser, socksPass)
	}
	for range targets {
		select {
		case ok := <-results:
			if ok {
				return true
			}
		case <-cancelled:
			return false
		}
	}
	return false
}

func probe(target, user, pass string, stop <-chan struct{}) bool {
	host, portStr, err := net.SplitHostPort(target)
	ip := net.ParseIP(host).To4()
	port, perr := strconv.Atoi(portStr)
	if err != nil || ip == nil || perr != nil {
		return false
	}
	conn, err := net.DialTimeout("tcp", socksAddr, 2*time.Second)
	if err != nil {
		return false
	}
	defer conn.Close()
	conn.SetDeadline(time.Now().Add(4 * time.Second))
	done := make(chan struct{})
	defer close(done)
	go func() {
		select {
		case <-stop:
			conn.Close() // přeruší čekání na odpověď
		case <-done:
		}
	}()

	reply := make([]byte, 2)
	// pozdrav: SOCKS5, 1 metoda, 0x02 = jméno/heslo (RFC 1928, 1929)
	if _, err := conn.Write([]byte{5, 1, 2}); err != nil {
		return false
	}
	if _, err := io.ReadFull(conn, reply); err != nil || reply[0] != 5 || reply[1] != 2 {
		return false
	}
	auth := []byte{1, byte(len(user))}
	auth = append(auth, user...)
	auth = append(auth, byte(len(pass)))
	auth = append(auth, pass...)
	if _, err := conn.Write(auth); err != nil {
		return false
	}
	if _, err := io.ReadFull(conn, reply); err != nil || reply[1] != 0 {
		return false
	}
	req := []byte{5, 1, 0, 1, ip[0], ip[1], ip[2], ip[3], byte(port >> 8), byte(port)}
	if _, err := conn.Write(req); err != nil {
		return false
	}
	head := make([]byte, 4)
	if _, err := io.ReadFull(conn, head); err != nil {
		return false
	}
	return head[0] == 5 && head[1] == 0
}

func current() status {
	s := status{OK: true, Proxy: socksAddr}
	if _, err := os.Stat(wgPath); err == nil {
		s.HasProfile = true
		if conf, err := loadProfile(); err == nil {
			s.Endpoint = endpoint(conf)
		}
	}
	s.Profiles, s.Active = listProfiles()
	s.Running = running()
	if s.Running {
		s.Connected = connected()
		s.SocksUser = socksUser
		s.SocksPass = socksPass
	}
	return s
}

func start() error {
	if running() {
		return nil
	}
	conf, err := loadProfile()
	if err != nil {
		return err
	}
	exe, _ := os.Executable()
	wireproxy := filepath.Join(filepath.Dir(exe), wireproxyName)
	if _, err := os.Stat(wireproxy); err != nil {
		return fail("noWireproxy", "", wireproxyName+" is missing next to the VPN helper")
	}
	user, err := randomToken()
	if err != nil {
		return err
	}
	pass, err := randomToken()
	if err != nil {
		return err
	}
	if err := os.MkdirAll(dataDir, 0o700); err != nil {
		return err
	}
	if err := os.WriteFile(runPath, []byte(runConfig(conf, user, pass)), 0o600); err != nil {
		return err
	}
	// wireproxy konfiguraci načte hned po spuštění; smazat ji, jakmile start skončí
	// (tunel odpovídá, vypršel čas, nebo wireproxy skončila)
	defer os.Remove(runPath)
	cmd := exec.Command(wireproxy, "-s", "-c", runPath)
	prepareCmd(cmd)
	if err := cmd.Start(); err != nil {
		return err
	}
	proc = cmd
	exited = make(chan struct{})
	socksUser, socksPass = user, pass
	probeAddr = probeTarget(conf)
	go func(c *exec.Cmd, done chan struct{}) { c.Wait(); close(done) }(cmd, exited)

	// počkat, až tunel odpoví (max. ~15 s); když ne, wireproxy necháme běžet
	// a prohlížeč uvidí Connected=false
	deadline := time.Now().Add(15 * time.Second)
	for time.Now().Before(deadline) && running() {
		if connected() {
			return nil
		}
		select {
		case <-cancelled:
			return nil
		case <-time.After(500 * time.Millisecond):
		}
	}
	if !running() {
		socksUser, socksPass = "", ""
		return fail("wireproxyFailed", "", "wireproxy failed to start - check the profile")
	}
	return nil
}

func stop() {
	if running() {
		proc.Process.Kill()
		<-exited
	}
	proc = nil
	socksUser, socksPass = "", ""
}

func handle(req request) status {
	mu.Lock()
	defer mu.Unlock()
	var err error
	switch req.Cmd {
	case "status":
	case "setProfile":
		err = addProfile(req.Name, req.Conf)
	case "selectProfile":
		err = selectProfile(req.ID)
	case "renameProfile":
		err = renameProfile(req.ID, req.Name)
	case "removeProfile":
		err = removeProfile(req.ID)
	case "start":
		err = start()
	case "restart":
		// zaseknutý tunel: nová wireproxy = nové spojení se serverem (jiný místní port)
		stop()
		err = start()
	case "stop":
		stop()
	default:
		err = fail("unknownCommand", req.Cmd, "unknown command "+req.Cmd)
	}
	s := current()
	if err != nil {
		s.OK = false
		s.Error = err.Error()
		var ve *vpnError
		if errors.As(err, &ve) {
			s.ErrorCode, s.ErrorArg = ve.code, ve.arg
		} else {
			s.ErrorCode, s.ErrorArg = "io", err.Error() // soubory, registr, spuštění programu
		}
	}
	return s
}

func read(r io.Reader) (request, error) {
	var req request
	var size uint32
	if err := binary.Read(r, binary.LittleEndian, &size); err != nil {
		return req, err
	}
	if size > 1<<20 {
		return req, errors.New("message too large")
	}
	buf := make([]byte, size)
	if _, err := io.ReadFull(r, buf); err != nil {
		return req, err
	}
	return req, json.Unmarshal(buf, &req)
}

func write(w io.Writer, s status) error {
	buf, _ := json.Marshal(s)
	if err := binary.Write(w, binary.LittleEndian, uint32(len(buf))); err != nil {
		return err
	}
	_, err := w.Write(buf)
	return err
}

func main() {
	migrate()
	reconcile()        // chybu (profil nejde rozšifrovat) ukáže start
	os.Remove(runPath) // zbytek po pádu
	q := newQueue()
	go func() {
		in := bufio.NewReader(os.Stdin)
		for {
			req, err := read(in)
			if err != nil {
				q.close() // prohlížeč spojení zavřel
				return
			}
			q.add(req)
		}
	}()
	for j := range q.jobs {
		cancelled = j.cancel
		s := handle(j.req)
		q.done()
		if write(os.Stdout, s) != nil {
			break
		}
	}
	cancelled = nil
	mu.Lock()
	stop()
	mu.Unlock()
}
