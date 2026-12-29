package main

import "sync"

// Fronta požadavků z prohlížeče. Odpovídá se na ně popořadě, ale čekání na tunel, který
// neodpovídá (start až 15 s, kontrola až 4 s), nesmí zdržet vypnutí VPN ani jiný profil:
// takový požadavek čekání všech předchozích ukončí.

type job struct {
	req    request
	cancel chan struct{}
}

type queue struct {
	mu      sync.Mutex
	pending []*job // i ten, který se právě zpracovává
	jobs    chan *job
}

func newQueue() *queue { return &queue{jobs: make(chan *job, 256)} }

func interrupts(cmd string) bool {
	switch cmd {
	case "stop", "selectProfile", "setProfile", "removeProfile":
		return true
	}
	return false
}

func (q *queue) cancelPending() {
	for _, j := range q.pending {
		select {
		case <-j.cancel:
		default:
			close(j.cancel)
		}
	}
}

func (q *queue) add(req request) {
	j := &job{req: req, cancel: make(chan struct{})}
	q.mu.Lock()
	if interrupts(req.Cmd) {
		q.cancelPending()
	}
	q.pending = append(q.pending, j)
	q.mu.Unlock()
	q.jobs <- j
}

// Nejstarší požadavek je hotový
func (q *queue) done() {
	q.mu.Lock()
	q.pending = q.pending[1:]
	q.mu.Unlock()
}

func (q *queue) close() {
	q.mu.Lock()
	q.cancelPending()
	q.mu.Unlock()
	close(q.jobs)
}
