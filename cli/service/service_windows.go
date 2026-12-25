package service

import (
	"context"
	"encoding/binary"
	"fmt"
	"io"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"time"
	"unicode/utf16"
	"unsafe"

	"golang.org/x/sys/windows"
)

func taskName(home string) string { return "SSDiskDB-" + nativeID(home) }
func stopPath(home string) string { return filepath.Join(home, "service-stop") }

// Run manages the sign-in task. from is a data folder that a new installation
// starts with (see importData), or "".
func Run(ctx context.Context, out io.Writer, action, from string) error {
	home, err := nativeHome("")
	if err != nil {
		return err
	}
	unlock, err := lockWindowsService(home)
	if err != nil {
		return err
	}
	defer unlock()
	cfg, err := readNativeConfig(home)
	if action == "install" {
		cfg, err = prepareNativeConfig(home)
	}
	if os.IsNotExist(err) && action == "uninstall" {
		return nil
	}
	if err != nil {
		return fmt.Errorf("service configuration: %w", err)
	}
	switch action {
	case "install":
		if err := importData(out, from, cfg.dataDir(), nil); err != nil {
			return err
		}
		if err := registerTask(ctx, out, cfg); err != nil {
			return err
		}
		return startTask(ctx, out, cfg)
	case "start":
		return startTask(ctx, out, cfg)
	case "stop":
		return stopTask(ctx, out, cfg)
	case "uninstall":
		if err := stopTask(ctx, out, cfg); err != nil {
			return err
		}
		state, err := taskState(ctx, home)
		if err != nil {
			return err
		}
		if state != "" {
			if err := nativeCommand(ctx, out, "schtasks.exe", "/Delete", "/TN", taskName(home), "/F"); err != nil {
				return err
			}
		}
		return os.Remove(manifestPath(home))
	case "status":
		state, err := taskState(ctx, home)
		if err != nil {
			return err
		}
		fmt.Fprintf(out, "Task %s: %s\n", taskName(home), state)
		if state != "Running" || !cfg.healthy(ctx) {
			return fmt.Errorf("services are not healthy")
		}
		_, err = fmt.Fprintln(out, "Engine and dashboard are healthy")
		return err
	case "logs":
		return cfg.logs(out)
	default:
		return fmt.Errorf("unknown service action %q", action)
	}
}

func lockWindowsService(home string) (func(), error) {
	name, err := windows.UTF16PtrFromString("Local\\SSDiskDBService-" + nativeID(home))
	if err != nil {
		return nil, err
	}
	mutex, err := windows.CreateMutex(nil, false, name)
	if err != nil && err != windows.ERROR_ALREADY_EXISTS {
		return nil, err
	}
	// A Windows mutex is owned by the calling OS thread.
	runtime.LockOSThread()
	result, err := windows.WaitForSingleObject(mutex, 60000)
	if err != nil || (result != windows.WAIT_OBJECT_0 && result != windows.WAIT_ABANDONED) {
		windows.CloseHandle(mutex)
		runtime.UnlockOSThread()
		return nil, fmt.Errorf("could not lock the service: result %d: %v", result, err)
	}
	return func() {
		_ = windows.ReleaseMutex(mutex)
		_ = windows.CloseHandle(mutex)
		runtime.UnlockOSThread()
	}, nil
}

func taskState(ctx context.Context, home string) (string, error) {
	// Query the invariant Task Scheduler state instead of localized schtasks output.
	const query = `$task = Get-ScheduledTask -TaskName $env:SSDISKDB_TASK_QUERY -ErrorAction SilentlyContinue; if ($null -ne $task) { if ($task.Description -ne 'SSDiskDB managed sign-in service') { throw 'Task is not managed by SSDiskDB' }; $task.State }; exit 0`
	cmd := exec.CommandContext(ctx, "powershell.exe", "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", query)
	cmd.Env = append(os.Environ(), "SSDISKDB_TASK_QUERY="+taskName(home))
	data, err := cmd.CombinedOutput()
	if err != nil {
		return "", fmt.Errorf("query service task: %s: %w", strings.TrimSpace(string(data)), err)
	}
	return strings.TrimSpace(string(data)), nil
}

func registerTask(ctx context.Context, out io.Writer, cfg nativeConfig) error {
	state, err := taskState(ctx, cfg.Home)
	if err != nil || state != "" {
		return err
	}
	account, err := user.Current()
	if err != nil {
		return err
	}
	// The task runs with the signed-in user's token, without passwords or elevation.
	args := "service supervise " + syscall.EscapeArg(cfg.Home)
	xml := fmt.Sprintf(`<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
 <RegistrationInfo><Description>SSDiskDB managed sign-in service</Description></RegistrationInfo>
 <Triggers><LogonTrigger><Enabled>true</Enabled><UserId>%s</UserId></LogonTrigger></Triggers>
 <Principals><Principal id="Owner"><UserId>%s</UserId><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>
 <Settings><MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy><DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries><StopIfGoingOnBatteries>false</StopIfGoingOnBatteries><AllowStartOnDemand>true</AllowStartOnDemand><Enabled>true</Enabled><ExecutionTimeLimit>PT0S</ExecutionTimeLimit><RestartOnFailure><Interval>PT1M</Interval><Count>3</Count></RestartOnFailure></Settings>
 <Actions Context="Owner"><Exec><Command>%s</Command><Arguments>%s</Arguments><WorkingDirectory>%s</WorkingDirectory></Exec></Actions>
</Task>`, xmlText(account.Uid), xmlText(account.Uid), xmlText(cfg.CLI), xmlText(args), xmlText(cfg.Home))
	f, err := os.CreateTemp(cfg.Home, "task-*.xml")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	data := []byte{0xff, 0xfe}
	for _, value := range utf16.Encode([]rune(xml)) {
		data = binary.LittleEndian.AppendUint16(data, value)
	}
	_, err = f.Write(data)
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	return nativeCommand(ctx, out, "schtasks.exe", "/Create", "/TN", taskName(cfg.Home), "/XML", f.Name())
}

func startTask(ctx context.Context, out io.Writer, cfg nativeConfig) error {
	state, err := taskState(ctx, cfg.Home)
	if err != nil {
		return err
	}
	if state == "" {
		return fmt.Errorf("service is not registered; run 'ssdiskdb service install'")
	}
	if state != "Running" {
		if err := cfg.checkPorts(); err != nil {
			return err
		}
		if err := os.Remove(stopPath(cfg.Home)); err != nil && !os.IsNotExist(err) {
			return err
		}
		if err := nativeCommand(ctx, out, "schtasks.exe", "/Run", "/TN", taskName(cfg.Home)); err != nil {
			return err
		}
	}
	return cfg.waitHealthy(ctx, out)
}

func stopTask(ctx context.Context, out io.Writer, cfg nativeConfig) error {
	state, err := taskState(ctx, cfg.Home)
	if err != nil || state == "" {
		return err
	}
	if state == "Running" || state == "Queued" {
		if err := os.WriteFile(stopPath(cfg.Home), nil, 0600); err != nil {
			return err
		}
		deadline := time.Now().Add(25 * time.Second)
		for time.Now().Before(deadline) && ctx.Err() == nil {
			state, err = taskState(ctx, cfg.Home)
			if err != nil {
				return err
			}
			if state != "Running" && state != "Queued" {
				break
			}
			time.Sleep(250 * time.Millisecond)
		}
		if state == "Running" || state == "Queued" {
			if err := nativeCommand(ctx, out, "schtasks.exe", "/End", "/TN", taskName(cfg.Home)); err != nil {
				return err
			}
		}
	}
	if err := os.Remove(stopPath(cfg.Home)); err != nil && !os.IsNotExist(err) {
		return err
	}
	_, err = fmt.Fprintln(out, "Services stopped")
	return err
}

type childProcess struct {
	cmd  *exec.Cmd
	done chan struct{}
}

func startChild(job windows.Handle, binary string, args []string, logPath string) (*childProcess, error) {
	log, err := os.OpenFile(logPath, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0600)
	if err != nil {
		return nil, err
	}
	defer log.Close()
	cmd := exec.Command(binary, args...)
	cmd.Stdout, cmd.Stderr = log, log
	cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: windows.CREATE_NEW_PROCESS_GROUP, HideWindow: true}
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	process, err := windows.OpenProcess(windows.PROCESS_SET_QUOTA|windows.PROCESS_TERMINATE, false, uint32(cmd.Process.Pid))
	if err == nil {
		err = windows.AssignProcessToJobObject(job, process)
		windows.CloseHandle(process)
	}
	if err != nil {
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
		return nil, err
	}
	child := &childProcess{cmd: cmd, done: make(chan struct{})}
	go func() {
		_ = cmd.Wait()
		close(child.done)
	}()
	return child, nil
}

func (c *childProcess) stop() {
	select {
	case <-c.done:
		return
	default:
	}
	_ = windows.GenerateConsoleCtrlEvent(windows.CTRL_BREAK_EVENT, uint32(c.cmd.Process.Pid))
	select {
	case <-c.done:
	case <-time.After(10 * time.Second):
		_ = c.cmd.Process.Kill()
		<-c.done
	}
}

// Supervise is launched by Task Scheduler and owns both child processes. The
// job object terminates the children even if the supervisor is forcibly killed.
func Supervise(ctx context.Context, home string) (result error) {
	cfg, err := readNativeConfig(home)
	if err != nil {
		return err
	}
	defer func() {
		if result == nil {
			return
		}
		if log, err := os.OpenFile(cfg.logPath("supervisor"), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0600); err == nil {
			fmt.Fprintf(log, "%s: %v\n", time.Now().Format(time.RFC3339), result)
			log.Close()
		}
	}()
	if _, err := os.Stat(stopPath(home)); err == nil {
		return nil
	}
	// Hide the dedicated task console while retaining console control events.
	kernel := windows.NewLazySystemDLL("kernel32.dll")
	window, _, _ := kernel.NewProc("GetConsoleWindow").Call()
	if window != 0 {
		_, _, _ = windows.NewLazySystemDLL("user32.dll").NewProc("ShowWindow").Call(window, 0)
	}
	job, err := windows.CreateJobObject(nil, nil)
	if err != nil {
		return err
	}
	defer windows.CloseHandle(job)
	limits := windows.JOBOBJECT_EXTENDED_LIMIT_INFORMATION{}
	limits.BasicLimitInformation.LimitFlags = windows.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
	if _, err := windows.SetInformationJobObject(job, windows.JobObjectExtendedLimitInformation, uintptr(unsafe.Pointer(&limits)), uint32(unsafe.Sizeof(limits))); err != nil {
		return err
	}
	server, err := startChild(job, cfg.Server, cfg.serverArgs(), cfg.logPath("server"))
	if err != nil {
		return err
	}
	defer server.stop()
	dashboard, err := startChild(job, cfg.Dashboard, cfg.dashboardArgs(), cfg.logPath("dashboard"))
	if err != nil {
		return err
	}
	defer dashboard.stop()
	ticker := time.NewTicker(200 * time.Millisecond)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return nil
		case <-server.done:
			return fmt.Errorf("engine exited unexpectedly")
		case <-dashboard.done:
			return fmt.Errorf("dashboard exited unexpectedly")
		case <-ticker.C:
			if _, err := os.Stat(stopPath(home)); err == nil {
				return nil
			}
		}
	}
}
