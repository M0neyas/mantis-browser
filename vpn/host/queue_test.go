package main

import (
	"net"
	"testing"
	"time"
)

func isCancelled(j *job) bool {
	select {
	case <-j.cancel:
		return true
	default:
		return false
	}
}

func TestQueueInterrupts(t *testing.T) {
	q := newQueue()
	for _, cmd := range []string{"start", "status", "renameProfile"} {
		q.add(request{Cmd: cmd})
	}
	start, status, rename := <-q.jobs, <-q.jobs, <-q.jobs
	if isCancelled(start) || isCancelled(status) {
		t.Fatal("stav ani přejmenování nesmí přerušit start")
	}
	q.done() // start je hotový
	q.add(request{Cmd: "stop"})
	stop := <-q.jobs
	if isCancelled(start) || !isCancelled(status) || !isCancelled(rename) || isCancelled(stop) {
		t.Fatal("vypnutí má přerušit jen to, co čeká před ním")
	}
	q.close()
	if !isCancelled(stop) {
		t.Fatal("zavření prohlížeče má přerušit všechno")
	}
	if _, open := <-q.jobs; open {
		t.Fatal("fronta má být zavřená")
	}
}

// Tunel, který spojení přijme a už neodpoví
func TestDeadTunnel(t *testing.T) {
	l, err := net.Listen("tcp", socksAddr)
	if err != nil {
		t.Skip("port obsazený: ", err)
	}
	defer l.Close()
	go func() {
		for {
			if _, err := l.Accept(); err != nil {
				return
			}
		}
	}()
	socksUser, socksPass, probeAddr = "u", "p", "10.0.0.1:53"
	defer func() { socksUser, socksPass, probeAddr, cancelled = "", "", fallbackProbe, nil }()

	begin := time.Now()
	if connected() || time.Since(begin) > 5*time.Second {
		t.Fatal("oba cíle se mají zkoušet najednou, trvalo to ", time.Since(begin))
	}
	cancel := make(chan struct{})
	cancelled = cancel
	time.AfterFunc(100*time.Millisecond, func() { close(cancel) })
	begin = time.Now()
	if connected() || time.Since(begin) > time.Second {
		t.Fatal("přerušení má být hned, trvalo to ", time.Since(begin))
	}
}
