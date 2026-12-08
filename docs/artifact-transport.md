# Checked, sent-twice artifact transport (spec v1)

Use this to pull a render or other binary file out of a VM through a test log,
without treating corrupted bytes as a judge result. jstack itself is language-neutral.

```sh
jstack artifact emit render.png --tag run42.render > runner.log
jstack artifact decode runner.log --tag run42.render --out recovered.png
```

In a VM, use one of the emitters below inside the test instead of the first command.
Capture the runner's raw stdout log, then decode it on the host **before** measuring
anything. Use a unique tag and output path per run. Decode exit **0** means the
complete file was verified; **2** means transport failure, not a judge's **1**
(artifact fails the judgment). CLI/IO errors exit **1** with the real error,
except that a transport failure still exits **2** if its failed-log copy cannot
be saved; that message includes both the transport reason and the IO error.
Do not continue a judge after a nonzero decode exit, even if an older output exists.
The destination directory must already exist. An output naming the source log
itself (including alternate path spellings, symlinks or hard links) is refused
before any writes, with exit **1** and both paths in the message.

## Origin and rationale

In trial C-2, a Front-made judge emitted one copy in 3000-character base64 chunks
with only a whole-file SHA-256. It failed with `binascii.Error: Incorrect padding`;
the failing log was overwritten under a revision-based name, losing the evidence
and costing a no-change build. C-3b found two mechanisms: pipe writes are atomic
only up to PIPE_BUF (the portable minimum is 512 bytes), and Swift `print()`
buffers, so even 400-character lines were spliced by `XPC connection interrupted`.

The fix is short lines, one unbuffered write per line, checks on individual
records, two copies, and a final whole-file hash. Spec v1 upgrades the original
8-hex chunk hash to 16 hex covering tag and index too, and repeats the header as
well. This detects moved/spliced chunks and lets either copy supply each record.
It is not a retry: both passes are always sent. There are no defensive retries or
best-effort partial files.

## Wire contract

- Tag: 1–40 characters from `[A-Za-z0-9._-]`.
- Chunk size: **225 bytes**, yielding at most 300 standard base64 characters,
  including `=` padding. Empty files have zero chunks.
- All fields are separated by one ASCII space. Integers are decimal with no
  leading zeros (except `0`). Hashes are lowercase hex.
- Header: `jstack-artifact/1 <tag> head <n> <size> <sha256> <check>`.
  `n = ceil(size / 225)`, `size` is the byte count, and `sha256` is the complete
  file's SHA-256, including the empty file's hash.
- Chunk: `jstack-artifact/1 <tag> <k> <payload> <check>`.
  `k` is 0 through n−1; payload encodes bytes `[225k, min(size, 225k+225))`.
- `check` is the first **16 lowercase hex characters of SHA-256 of the entire
  line before the final space and check** (no newline).
- Send header then chunks 0 through n−1, then exactly the same sequence again.
  Every record ends with `\n`, contains only printable ASCII before it, and is
  **less than 512 bytes including the newline**. Each complete line must be
  submitted in **one unbuffered write**. Do not use buffered `print`, split a
  line across calls, or batch lines into a large write. A short write is an
  error, not an invitation to send the remainder as another write.

## Decode and failures

Decode finds `jstack-artifact/1 <tag> ` anywhere in each line, allowing runner
prefixes. A candidate ends at the next `jstack-artifact/1 ` or end of line;
trailing whitespace is ignored. Only correctly checked, well-formed records
count. Other tags and damaged records are ignored. Order and duplicates do not
matter: any intact copy supplies a chunk.

The decoder requires one consistent header, every chunk, exact chunk and file
sizes, and the complete file SHA-256. Different valid headers under one tag fail
(emitted more than once with different content); conflicting valid chunks and
valid chunk indices outside the header's range also fail, rather than silently
choosing one. Checks detect accidental damage, not malicious authors: a foreign
record with a correct check is accepted as a candidate, but it cannot produce a
wrong final file without also matching the whole-file SHA-256. Use distinct tags
per run; identical repeated artifacts cannot be distinguished by this format.

Transport failures exit 2 and name the tag and actual reason: absent tag, no
intact header, disagreeing headers, all missing chunk indices, invalid chunk
range, conflicting chunks, size mismatch, or SHA-256 mismatch. The source log is
never changed or deleted. On each failure a byte-for-byte copy of the log read
is kept beside `--out` as `<out name>.<UTC timestamp>[-<i>].failed.log`, created
exclusively so earlier evidence is never overwritten. The message includes its
absolute path. Failure to preserve evidence is reported explicitly, not hidden.

Verification happens entirely before writing output. Success writes a unique
temporary file in the destination directory and renames it to `--out` (replacing
an existing output on success). Transport failure writes no output or temp file
and leaves any existing output untouched. Ordinary write/rename errors clean
up the owned temp file. An uncatchable kill or machine crash during writing can
leave a hidden `.<out name>.<UUID>.tmp` file, but cannot publish a partial file at
`--out`; jstack does not scan or delete leftovers belonging to other processes.
This is atomic publication, not a promise of power-loss durability.

## Python reference emitter

Complete script: save as `emit.py`; run `python3 emit.py <file> <tag>`.
`os.write` is unbuffered; each call below contains exactly one line.

```python
import base64
import hashlib
import os
import re
import sys


def emit(file, tag):
    if re.fullmatch(r"[A-Za-z0-9._-]{1,40}", tag) is None:
        raise ValueError("invalid artifact tag")
    with open(file, "rb") as source:
        data = source.read()
    n = (len(data) + 224) // 225
    digest = hashlib.sha256(data).hexdigest()
    head = f"jstack-artifact/1 {tag} head {n} {len(data)} {digest}"

    def send(body):
        check = hashlib.sha256(body.encode("ascii")).hexdigest()[:16]
        line = f"{body} {check}\n".encode("ascii")
        if os.write(1, line) != len(line):
            raise OSError("short artifact stdout write")

    for _ in range(2):
        send(head)
        for k in range(n):
            payload = base64.b64encode(data[k * 225:(k + 1) * 225]).decode("ascii")
            send(f"jstack-artifact/1 {tag} {k} {payload}")


if __name__ == "__main__":
    if len(sys.argv) != 3:
        raise SystemExit("usage: python3 emit.py <file> <tag>")
    emit(sys.argv[1], sys.argv[2])
```

## Swift reference emitter

XCTest-friendly: call `try emitArtifact(data, tag: "run42.render")` after making
the capture. Errors propagate out of the test. `FileHandle.standardOutput.write`
is called once per complete line, not `print()`; use the throwing API so write
failures are not swallowed. Foundation and CryptoKit are required.

```swift
import Foundation
import CryptoKit

func emitArtifact(_ data: Data, tag: String) throws {
    guard (1...40).contains(tag.utf8.count),
          tag.utf8.allSatisfy({ b in
              (65...90).contains(b) || (97...122).contains(b) ||
              (48...57).contains(b) || b == 46 || b == 95 || b == 45
          }) else {
        throw NSError(domain: "Artifact", code: 1,
                      userInfo: [NSLocalizedDescriptionKey: "invalid artifact tag"])
    }
    func sha(_ bytes: Data) -> String {
        SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
    }
    func send(_ body: String) throws {
        let check = String(sha(Data(body.utf8)).prefix(16))
        let line = Data("\(body) \(check)\n".utf8)
        try FileHandle.standardOutput.write(contentsOf: line)
    }
    let n = data.count / 225 + (data.count % 225 == 0 ? 0 : 1)
    let head = "jstack-artifact/1 \(tag) head \(n) \(data.count) \(sha(data))"
    for _ in 0..<2 {
        try send(head)
        for k in 0..<n {
            let lo = data.index(data.startIndex, offsetBy: k * 225)
            let hi = data.index(lo, offsetBy: min(225, data.count - k * 225))
            let payload = Data(data[lo..<hi]).base64EncodedString()
            try send("jstack-artifact/1 \(tag) \(k) \(payload)")
        }
    }
}
```

## Kotlin reference emitter

Call `emitArtifact(bytes, "run42.render")` from the test. Uses Java's standard
base64 (with padding), SHA-256 and a **non-buffered** `FileOutputStream` on stdout,
not `println` or a buffered writer. Do not close the process's shared stdout.

```kotlin
import java.io.FileDescriptor
import java.io.FileOutputStream
import java.security.MessageDigest
import java.util.Base64

fun emitArtifact(data: ByteArray, tag: String) {
    require(Regex("[A-Za-z0-9._-]{1,40}").matches(tag)) { "invalid artifact tag" }
    fun sha(bytes: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(bytes)
            .joinToString("") { "%02x".format(it.toInt() and 255) }
    val stdout = FileOutputStream(FileDescriptor.out)
    fun send(body: String) {
        val check = sha(body.toByteArray(Charsets.US_ASCII)).take(16)
        val line = "$body $check\n".toByteArray(Charsets.US_ASCII)
        stdout.write(line) // one unbuffered write call per complete line
    }
    val n = data.size / 225 + if (data.size % 225 == 0) 0 else 1
    val head = "jstack-artifact/1 $tag head $n ${data.size} ${sha(data)}"
    repeat(2) {
        send(head)
        for (k in 0 until n) {
            val lo = k * 225
            val hi = lo + minOf(225, data.size - lo)
            val payload = Base64.getEncoder().encodeToString(data.copyOfRange(lo, hi))
            send("jstack-artifact/1 $tag $k $payload")
        }
    }
}
```
