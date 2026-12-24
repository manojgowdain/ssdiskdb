"""Process CPU, RSS and I/O monotonic counters used by the paired benchmark."""
import json
import os
import sys
import time

def sample(pid):
    now=time.monotonic_ns()
    if sys.platform=="win32":
        import ctypes as c
        from ctypes import wintypes as w
        kernel=c.WinDLL("kernel32",use_last_error=True)
        psapi=c.WinDLL("psapi",use_last_error=True)
        kernel.OpenProcess.argtypes=[w.DWORD,w.BOOL,w.DWORD];kernel.OpenProcess.restype=w.HANDLE
        kernel.CloseHandle.argtypes=[w.HANDLE]
        handle=kernel.OpenProcess(0x410,False,pid)
        if not handle:raise c.WinError(c.get_last_error())
        class Counters(c.Structure):
            _fields_=[("reads",c.c_ulonglong),("writes",c.c_ulonglong),("other",c.c_ulonglong),("read_bytes",c.c_ulonglong),("write_bytes",c.c_ulonglong),("other_bytes",c.c_ulonglong)]
        class Memory(c.Structure):
            _fields_=[("cb",w.DWORD),("faults",w.DWORD)]+[(n,c.c_size_t) for n in ("peak_working","working","quota_peak_paged","quota_paged","quota_peak_nonpaged","quota_nonpaged","pagefile","peak_pagefile")]
        kernel.GetProcessTimes.argtypes=[w.HANDLE,*([c.POINTER(w.FILETIME)]*4)]
        kernel.GetProcessIoCounters.argtypes=[w.HANDLE,c.POINTER(Counters)]
        psapi.GetProcessMemoryInfo.argtypes=[w.HANDLE,c.POINTER(Memory),w.DWORD]
        try:
            files=[w.FILETIME() for _ in range(4)]
            if not kernel.GetProcessTimes(handle,*map(c.byref,files)):raise c.WinError(c.get_last_error())
            ticks=lambda t:(t.dwHighDateTime<<32)|t.dwLowDateTime
            counters=Counters();memory=Memory();memory.cb=c.sizeof(memory)
            if not kernel.GetProcessIoCounters(handle,c.byref(counters)):raise c.WinError(c.get_last_error())
            if not psapi.GetProcessMemoryInfo(handle,c.byref(memory),memory.cb):raise c.WinError(c.get_last_error())
            result=dict(cpu_ms=(ticks(files[2])+ticks(files[3]))/10000,rss=memory.working,read_bytes=counters.read_bytes,write_bytes=counters.write_bytes,io_kind="process transfers (file, socket, device)")
        finally:kernel.CloseHandle(handle)
    elif sys.platform.startswith("linux"):
        from pathlib import Path
        proc=Path("/proc")/str(pid)
        stat=(proc/"stat").read_text().rsplit(")",1)[1].split()
        io=dict(line.split(":",1) for line in (proc/"io").read_text().splitlines())
        result=dict(cpu_ms=(int(stat[11])+int(stat[12]))*1000/os.sysconf("SC_CLK_TCK"),rss=int(stat[21])*os.sysconf("SC_PAGE_SIZE"),read_bytes=int(io["read_bytes"]),write_bytes=int(io["write_bytes"]),io_kind="process storage I/O")
    else:
        result=dict(cpu_ms=None,rss=None,read_bytes=None,write_bytes=None,io_kind="unavailable")
    result["sample_ns"]=now
    return result

# One process gives an object, several give a list.
samples=[sample(int(pid)) for pid in sys.argv[1:]]
print(json.dumps(samples[0] if len(samples)==1 else samples))
