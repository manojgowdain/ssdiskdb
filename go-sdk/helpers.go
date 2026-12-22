package ssdiskdb

// Job queues, event topics, locks, leader election and pub/sub (step 12.9).
// Thin layers over the server's 1.0 operations (queueAdd, xreadgroup,
// lockAcquire, ...), so they work the same over gRPC and HTTP.

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/manojgowdain/ssdiskdb-go/internal/pb"
)

func randomName(prefix string) string {
	b := make([]byte, 4)
	_, _ = rand.Read(b)
	return prefix + "-" + hex.EncodeToString(b)
}

// Worker is a loop started by Queue.Process or TopicGroup.Consume.
type Worker struct {
	cancel context.CancelFunc
	done   sync.WaitGroup
}

// Stop stops taking new work and waits for the work in hand to finish.
func (w *Worker) Stop() {
	w.cancel()
	w.done.Wait()
}

func startWorker(ctx context.Context, threads int, loop func(ctx context.Context)) *Worker {
	ctx, cancel := context.WithCancel(ctx)
	w := &Worker{cancel: cancel}
	if threads < 1 {
		threads = 1
	}
	for i := 0; i < threads; i++ {
		w.done.Add(1)
		go func() {
			defer w.done.Done()
			loop(ctx)
		}()
	}
	return w
}

func pause(ctx context.Context, d time.Duration) {
	select {
	case <-ctx.Done():
	case <-time.After(d):
	}
}

// ---- Queues ----

// Queue is a job queue; get one with Client.Queue.
type Queue struct {
	c    *Client
	Name string
}

// Queue returns the job queue called name.
func (c *Client) Queue(name string) *Queue { return &Queue{c: c, Name: name} }

// QueueAddOptions configures Queue.Add. Times are in milliseconds; zero
// fields are left out.
type QueueAddOptions struct {
	Delay    int64
	Priority int64
	// Attempts is how many times the job may run before it is dead (default 1).
	Attempts int64
	// Backoff is the wait between attempts: milliseconds, or
	// map[string]any{"type": "exponential", "delay": 1000}.
	Backoff any
	// JobID is your own ID: adding an ID that exists adds nothing.
	JobID string
	// Repeat is map[string]any{"every": ms} or {"cron": "*/5 * * * *"}.
	Repeat map[string]any
}

func (o QueueAddOptions) wire() map[string]any {
	out := map[string]any{}
	if o.Delay > 0 {
		out["delay"] = o.Delay
	}
	if o.Priority != 0 {
		out["priority"] = o.Priority
	}
	if o.Attempts > 0 {
		out["attempts"] = o.Attempts
	}
	if o.Backoff != nil {
		out["backoff"] = o.Backoff
	}
	if o.JobID != "" {
		out["jobId"] = o.JobID
	}
	if o.Repeat != nil {
		out["repeat"] = o.Repeat
	}
	return out
}

// Job is one job of a queue.
type Job struct {
	ID           string
	Data         any
	State        string
	Priority     int64
	Attempts     int64
	AttemptsMade int64
	CreatedAt    int64
	RunAt        int64
	Progress     any
	Result       any
	Error        string
	Worker       string
}

type jobRecord struct {
	ID           string    `json:"id"`
	Data         wireValue `json:"data"`
	State        string    `json:"state"`
	Priority     int64     `json:"priority"`
	Attempts     int64     `json:"attempts"`
	AttemptsMade int64     `json:"attemptsMade"`
	CreatedAt    int64     `json:"createdAt"`
	RunAt        int64     `json:"runAt"`
	Progress     wireValue `json:"progress"`
	Result       wireValue `json:"result"`
	Error        *string   `json:"error"`
	Worker       *string   `json:"worker"`
}

func (r jobRecord) job() Job {
	j := Job{ID: r.ID, Data: r.Data.value, State: r.State, Priority: r.Priority, Attempts: r.Attempts,
		AttemptsMade: r.AttemptsMade, CreatedAt: r.CreatedAt, RunAt: r.RunAt, Progress: r.Progress.value, Result: r.Result.value}
	if r.Error != nil {
		j.Error = *r.Error
	}
	if r.Worker != nil {
		j.Worker = *r.Worker
	}
	return j
}

func jobs(records []jobRecord) []Job {
	out := make([]Job, len(records))
	for i, r := range records {
		out[i] = r.job()
	}
	return out
}

// QueueCounts is the number of jobs in each state.
type QueueCounts struct {
	Waiting   int64 `json:"waiting"`
	Delayed   int64 `json:"delayed"`
	Active    int64 `json:"active"`
	Completed int64 `json:"completed"`
	Dead      int64 `json:"dead"`
	Paused    bool  `json:"paused"`
	Repeats   int64 `json:"repeats"`
}

// Add adds a job and returns its ID (or the repeat key).
func (q *Queue) Add(ctx context.Context, data any, options QueueAddOptions) (string, error) {
	return query[string](ctx, q.c, write, "queueAdd", q.Name, data, options.wire())
}

// Reserve takes up to count ready jobs for worker, each held for visibility;
// block > 0 waits that long for one.
func (q *Queue) Reserve(ctx context.Context, worker string, count int, visibility, block time.Duration) ([]Job, error) {
	options := map[string]any{"count": count, "visibility": visibility.Milliseconds()}
	if block > 0 {
		options["block"] = block.Milliseconds()
	}
	records, err := query[[]jobRecord](ctx, q.c, write, "queueReserve", q.Name, worker, options)
	return jobs(records), err
}

// Ack marks an active job done with a result (nil for none); false if it was no longer active.
func (q *Queue) Ack(ctx context.Context, id string, result any) (bool, error) {
	args := []any{q.Name, id}
	if result != nil {
		args = append(args, result)
	}
	return query[bool](ctx, q.c, write, "queueAck", args...)
}

// Fail fails this attempt and returns the job's new state ("waiting",
// "delayed" or "dead"), or "" if it was not active.
func (q *Queue) Fail(ctx context.Context, id, reason string) (string, error) {
	state, err := query[*string](ctx, q.c, write, "queueFail", q.Name, id, reason)
	if state == nil {
		return "", err
	}
	return *state, err
}

// Get returns a job; ErrNotFound if there is none.
func (q *Queue) Get(ctx context.Context, id string) (Job, error) {
	record, err := query[*jobRecord](ctx, q.c, read, "queueGet", q.Name, id)
	if err != nil {
		return Job{}, err
	}
	if record == nil {
		return Job{}, ErrNotFound
	}
	return record.job(), nil
}

// List returns jobs in one state, oldest first.
func (q *Queue) List(ctx context.Context, state string, start, count int) ([]Job, error) {
	records, err := query[[]jobRecord](ctx, q.c, read, "queueList", q.Name, state, map[string]any{"start": start, "count": count})
	return jobs(records), err
}

// Counts returns the number of jobs in each state.
func (q *Queue) Counts(ctx context.Context) (QueueCounts, error) {
	return query[QueueCounts](ctx, q.c, read, "queueCounts", q.Name)
}

// Pause stops handing out jobs; Resume starts again.
func (q *Queue) Pause(ctx context.Context) error { return run(ctx, q.c, "queuePause", q.Name) }

// Resume undoes Pause.
func (q *Queue) Resume(ctx context.Context) error { return run(ctx, q.c, "queueResume", q.Name) }

// Retry moves a dead job back to waiting.
func (q *Queue) Retry(ctx context.Context, id string) (bool, error) {
	return query[bool](ctx, q.c, write, "queueRetry", q.Name, id)
}

// Delete deletes the queue and all its jobs.
func (q *Queue) Delete(ctx context.Context) (bool, error) {
	return query[bool](ctx, q.c, write, "queueDelete", q.Name)
}

// ProcessOptions configures Queue.Process.
type ProcessOptions struct {
	Concurrency int           // jobs handled at once (default 1)
	Visibility  time.Duration // how long a job is held (default 30 s)
	Block       time.Duration // how long one reserve waits (default 5 s)
	Worker      string        // this worker's name (default a random one)
	OnError     func(error)   // called when the server cannot be reached
}

// Process runs handler for each job until ctx ends or the worker is stopped:
// its result acks the job, an error fails the attempt.
func (q *Queue) Process(ctx context.Context, handler func(context.Context, Job) (any, error), options ProcessOptions) *Worker {
	if options.Visibility == 0 {
		options.Visibility = 30 * time.Second
	}
	if options.Block == 0 {
		options.Block = 5 * time.Second
	}
	if options.Worker == "" {
		options.Worker = randomName("worker")
	}
	return startWorker(ctx, options.Concurrency, func(ctx context.Context) {
		for ctx.Err() == nil {
			list, err := q.Reserve(ctx, options.Worker, 1, options.Visibility, options.Block)
			if err != nil {
				if ctx.Err() != nil {
					return
				}
				if options.OnError != nil {
					options.OnError(err)
				}
				pause(ctx, time.Second)
				continue
			}
			for _, job := range list {
				// Finish the job even if ctx ended meanwhile.
				done := context.WithoutCancel(ctx)
				result, err := handler(ctx, job)
				if err != nil {
					_, _ = q.Fail(done, job.ID, err.Error())
				} else {
					_, _ = q.Ack(done, job.ID, result)
				}
			}
		}
	})
}

// ---- Topics ----

// Topic is an event topic: a stream with consumer groups. Get one with Client.Topic.
type Topic struct {
	c    *Client
	Name string
}

// Topic returns the event topic called name.
func (c *Client) Topic(name string) *Topic { return &Topic{c: c, Name: name} }

// Publish appends an event and returns its ID.
func (t *Topic) Publish(ctx context.Context, fields map[string]any) (string, error) {
	return t.c.XAdd(ctx, t.Name, "", fields)
}

// Replay returns the entries from a point in time onwards (count 0: all).
func (t *Topic) Replay(ctx context.Context, since time.Time, count int64) ([]StreamEntry, error) {
	return t.c.XRange(ctx, t.Name, fmt.Sprintf("%d-0", since.UnixMilli()), "+", count)
}

// Length returns the number of entries.
func (t *Topic) Length(ctx context.Context) (int64, error) {
	return query[int64](ctx, t.c, read, "xlen", t.Name)
}

// Group returns the consumer group called name.
func (t *Topic) Group(name string) *TopicGroup { return &TopicGroup{c: t.c, Topic: t.Name, Name: name} }

// TopicGroup is a consumer group of a topic.
type TopicGroup struct {
	c     *Client
	Topic string
	Name  string
}

// Create creates the group reading from start ("$" new entries, "0-0" all);
// false if it exists already.
func (g *TopicGroup) Create(ctx context.Context, start string) (bool, error) {
	_, err := g.c.call(ctx, write, "xgroupCreate", []any{g.Topic, g.Name, start, map[string]any{"mkstream": true}})
	var refused *OperationError
	if errors.As(err, &refused) && strings.Contains(refused.Error(), "BUSYGROUP") {
		return false, nil
	}
	return err == nil, err
}

// Read returns new entries for consumer (at most count; block > 0 waits for some).
func (g *TopicGroup) Read(ctx context.Context, consumer string, count int, block time.Duration) ([]StreamEntry, error) {
	options := map[string]any{"count": count}
	if block > 0 {
		options["block"] = block.Milliseconds()
	}
	answer, err := query[[]streamAnswer](ctx, g.c, write, "xreadgroup", g.Name, consumer, map[string]any{g.Topic: ">"}, options)
	if err != nil || len(answer) == 0 {
		return nil, err
	}
	return streamEntries(answer[0].Entries), nil
}

// Ack acknowledges entries; returns how many were pending.
func (g *TopicGroup) Ack(ctx context.Context, ids ...string) (int64, error) {
	return query[int64](ctx, g.c, write, "xack", g.Topic, g.Name, ids)
}

// Pending returns how many entries were delivered and not acknowledged.
func (g *TopicGroup) Pending(ctx context.Context) (int64, error) {
	answer, err := query[struct {
		Count int64 `json:"count"`
	}](ctx, g.c, read, "xpending", g.Topic, g.Name)
	return answer.Count, err
}

// Consume creates the group if needed and runs handler for each new entry,
// acknowledging it when handler returns nil.
func (g *TopicGroup) Consume(ctx context.Context, handler func(context.Context, StreamEntry) error, consumer string, block time.Duration, onError func(error)) *Worker {
	if consumer == "" {
		consumer = randomName("consumer")
	}
	if block == 0 {
		block = 5 * time.Second
	}
	if _, err := g.Create(ctx, "$"); err != nil && onError != nil {
		onError(err)
	}
	return startWorker(ctx, 1, func(ctx context.Context) {
		for ctx.Err() == nil {
			entries, err := g.Read(ctx, consumer, 10, block)
			if err != nil {
				if ctx.Err() != nil {
					return
				}
				if onError != nil {
					onError(err)
				}
				pause(ctx, time.Second)
				continue
			}
			for _, entry := range entries {
				if err := handler(ctx, entry); err != nil {
					if onError != nil {
						onError(err)
					}
					continue // left pending
				}
				_, _ = g.Ack(context.WithoutCancel(ctx), entry.ID)
			}
		}
	})
}

// ---- Locks ----

// Lease is a held lock: its fencing token and when it runs out (ms since 1970).
type Lease struct {
	Token     int64 `json:"token"`
	ExpiresAt int64 `json:"expiresAt"`
}

// LockOptions configures a lock; zero fields take the server's defaults.
type LockOptions struct {
	TTL   time.Duration // lease length (default 30 s)
	Limit int           // holders at once (a semaphore)
	Mode  string        // "read" (shared) or "write" (exclusive, the default)
	Owner string        // this holder's name (default a random one)
}

// Lock is a distributed lock with fencing tokens; get one with Client.Lock.
type Lock struct {
	c       *Client
	Name    string
	Owner   string
	ttl     time.Duration
	options map[string]any
}

// Lock returns the lock called name.
func (c *Client) Lock(name string, options LockOptions) *Lock {
	if options.TTL == 0 {
		options.TTL = 30 * time.Second
	}
	if options.Owner == "" {
		options.Owner = randomName("owner")
	}
	wire := map[string]any{"ttl": options.TTL.Milliseconds()}
	if options.Limit > 0 {
		wire["limit"] = options.Limit
	}
	if options.Mode != "" {
		wire["mode"] = options.Mode
	}
	return &Lock{c: c, Name: name, Owner: options.Owner, ttl: options.TTL, options: wire}
}

// Acquire takes the lock, waiting up to wait; nil when it is still taken.
func (l *Lock) Acquire(ctx context.Context, wait time.Duration) (*Lease, error) {
	options := map[string]any{}
	for k, v := range l.options {
		options[k] = v
	}
	if wait > 0 {
		options["block"] = wait.Milliseconds()
	}
	return query[*Lease](ctx, l.c, write, "lockAcquire", l.Name, l.Owner, options)
}

// Renew extends the lease; nil when it was lost.
func (l *Lock) Renew(ctx context.Context) (*Lease, error) {
	return query[*Lease](ctx, l.c, write, "lockRenew", l.Name, l.Owner, l.ttl.Milliseconds())
}

// Release gives the lock up; false if this owner did not hold it.
func (l *Lock) Release(ctx context.Context) (bool, error) {
	return query[bool](ctx, l.c, write, "lockRelease", l.Name, l.Owner)
}

// Valid reports whether token is still a current lease of the lock.
func (l *Lock) Valid(ctx context.Context, token int64) (bool, error) {
	return query[bool](ctx, l.c, read, "lockValid", l.Name, token)
}

// ErrLockTaken is returned by WithLock when the lock stays taken for the whole wait.
var ErrLockTaken = errors.New("ssdiskdb: the lock is held by someone else")

// WithLock runs fn while holding lock name, renewing the lease in the
// background and releasing it afterwards.
func (c *Client) WithLock(ctx context.Context, name string, wait time.Duration, options LockOptions, fn func(context.Context, Lease) error) error {
	lock := c.Lock(name, options)
	lease, err := lock.Acquire(ctx, wait)
	if err != nil {
		return err
	}
	if lease == nil {
		return ErrLockTaken
	}
	renewCtx, stop := context.WithCancel(ctx)
	var renewing sync.WaitGroup
	renewing.Add(1)
	go func() {
		defer renewing.Done()
		ticker := time.NewTicker(max(lock.ttl/3, 50*time.Millisecond))
		defer ticker.Stop()
		for {
			select {
			case <-renewCtx.Done():
				return
			case <-ticker.C:
				_, _ = lock.Renew(renewCtx)
			}
		}
	}()
	defer func() {
		stop()
		renewing.Wait()
		_, _ = lock.Release(context.WithoutCancel(ctx))
	}()
	return fn(ctx, *lease)
}

// ---- Leader election ----

// Election campaigns for leader of a group until Stop.
type Election struct {
	c         *Client
	group     string
	candidate string
	ttl       time.Duration
	mu        sync.Mutex
	lease     *Lease
	worker    *Worker
}

// ElectLeader starts campaigning for leader of group (ttl 0: 15 s; an empty
// candidate gets a random name).
func (c *Client) ElectLeader(ctx context.Context, group, candidate string, ttl time.Duration) *Election {
	if ttl == 0 {
		ttl = 15 * time.Second
	}
	if candidate == "" {
		candidate = randomName("candidate")
	}
	e := &Election{c: c, group: group, candidate: candidate, ttl: ttl}
	e.campaign(ctx)
	e.worker = startWorker(ctx, 1, func(ctx context.Context) {
		for {
			pause(ctx, max(ttl/3, 50*time.Millisecond))
			if ctx.Err() != nil {
				return
			}
			e.campaign(ctx)
		}
	})
	return e
}

func (e *Election) campaign(ctx context.Context) {
	lease, err := query[*Lease](ctx, e.c, write, "leaderElect", e.group, e.candidate, map[string]any{"ttl": e.ttl.Milliseconds()})
	e.mu.Lock()
	defer e.mu.Unlock()
	if err != nil {
		if e.lease != nil && time.Now().UnixMilli() >= e.lease.ExpiresAt {
			e.lease = nil
		}
		return
	}
	e.lease = lease
}

// IsLeader reports whether this candidate leads now.
func (e *Election) IsLeader() bool {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.lease != nil && time.Now().UnixMilli() < e.lease.ExpiresAt
}

// Token returns the fencing token of the current leadership, 0 if none.
func (e *Election) Token() int64 {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.lease == nil {
		return 0
	}
	return e.lease.Token
}

// Stop stops campaigning and steps down.
func (e *Election) Stop(ctx context.Context) error {
	e.worker.Stop()
	e.mu.Lock()
	leading := e.lease != nil
	e.lease = nil
	e.mu.Unlock()
	if !leading {
		return nil
	}
	return run(ctx, e.c, "leaderResign", e.group, e.candidate)
}

// ---- Pub/sub ----

// Publish sends a message on a subject and returns how many subscribers received it.
func (c *Client) Publish(ctx context.Context, subject string, message []byte) (int64, error) {
	if c.grpc != nil {
		var receivers uint64
		ctx, cancel := c.withTimeout(ctx)
		defer cancel()
		err := c.grpc.run(ctx, write, "publish", func(ctx context.Context) error {
			answer, err := c.grpc.service.Publish(ctx, &pb.PublishRequest{Subject: subject, Payload: message})
			receivers = answer.GetReceivers()
			return err
		})
		return int64(receivers), err
	}
	body, err := json.Marshal(map[string]any{"subject": subject, "message": base64.StdEncoding.EncodeToString(message), "encoding": "base64"})
	if err != nil {
		return 0, err
	}
	data, err := c.request(ctx, write, "publish", http.MethodPost, "/v1/publish", body)
	if err != nil {
		return 0, err
	}
	var answer struct {
		Receivers int64 `json:"receivers"`
	}
	return answer.Receivers, json.Unmarshal(data, &answer)
}

// Request sends a message to a subject and waits up to timeout (0: 5 s) for one reply.
func (c *Client) Request(ctx context.Context, subject string, message []byte, timeout time.Duration) ([]byte, error) {
	if timeout == 0 {
		timeout = 5 * time.Second
	}
	ctx, cancel := context.WithTimeout(ctx, timeout+2*time.Second)
	defer cancel()
	if c.grpc != nil {
		var reply []byte
		err := c.grpc.run(ctx, write, "request", func(ctx context.Context) error {
			answer, err := c.grpc.service.Request(ctx, &pb.PublishRequest{Subject: subject, Payload: message, TimeoutMs: uint32(timeout.Milliseconds())})
			reply = answer.GetPayload()
			return err
		})
		return reply, err
	}
	body, err := json.Marshal(map[string]any{"subject": subject, "message": base64.StdEncoding.EncodeToString(message),
		"encoding": "base64", "timeoutMs": timeout.Milliseconds()})
	if err != nil {
		return nil, err
	}
	data, err := c.request(ctx, write, "request", http.MethodPost, "/v1/request", body)
	if err != nil {
		return nil, err
	}
	var answer struct {
		Message  string `json:"message"`
		Encoding string `json:"encoding"`
	}
	if err := json.Unmarshal(data, &answer); err != nil {
		return nil, err
	}
	if answer.Encoding == "base64" {
		return base64.StdEncoding.DecodeString(answer.Message)
	}
	return []byte(answer.Message), nil
}
