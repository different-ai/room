import Foundation
import CryptoKit
import Darwin

let fm = FileManager.default
let home = fm.homeDirectoryForCurrentUser
let cloud = home.appendingPathComponent("Library/Mobile Documents/com~apple~CloudDocs")
let folder = CommandLine.arguments.dropFirst(2).first ?? "Downloads"
let state = home.appendingPathComponent("Library/Application Support/Room")
let package = ["Cap","Ableton"].contains(folder)
let zip = folder == "ZIPs" || package
let source = package ? state.appendingPathComponent("staging/\(folder)") :
    home.appendingPathComponent(folder == "ZIPs" ? "Downloads" : folder)
let archive = cloud.appendingPathComponent("Room").appendingPathComponent(folder)
let extensions = zip ? ["zip"] : ["mov","mp4"]
let keys: Set<URLResourceKey> = [.isUbiquitousItemKey, .ubiquitousItemIsUploadedKey,
    .ubiquitousItemIsUploadingKey, .ubiquitousItemUploadingErrorKey,
    .ubiquitousItemHasUnresolvedConflictsKey, .ubiquitousItemDownloadingStatusKey]

struct Failure: Error, CustomStringConvertible { let description: String }
func check(_ condition: Bool, _ message: String) throws {
    if !condition { throw Failure(description: message) }
}
func info(_ u: URL) throws -> stat {
    var s = stat()
    try check(lstat(u.path, &s) == 0, "Cannot inspect \(u.lastPathComponent)")
    return s
}
func directory(_ u: URL, create: Bool = false) throws {
    if create && mkdir(u.path, 0o700) != 0 && errno != EEXIST { throw Failure(description: "Cannot create archive") }
    let s = try info(u)
    try check(s.st_mode & S_IFMT == S_IFDIR && u.resolvingSymlinksInPath().path == u.path &&
        s.st_uid == getuid(), "Unsafe directory: \(u.path)")
}
func fingerprint(_ s: stat) -> String {
    "\(s.st_dev):\(s.st_ino):\(s.st_size):\(s.st_mtimespec.tv_sec):\(s.st_mtimespec.tv_nsec):\(s.st_ctimespec.tv_sec):\(s.st_ctimespec.tv_nsec)"
}
func digest(_ u: URL) throws -> SHA256.Digest {
    let f = try FileHandle(forReadingFrom: u)
    defer { try? f.close() }
    var hash = SHA256()
    while let data = try f.read(upToCount: 1048576), !data.isEmpty { hash.update(data: data) }
    return hash.finalize()
}
func uploaded(_ u: URL) throws -> Bool {
    let v = try URL(fileURLWithPath: u.path).resourceValues(forKeys: keys)
    if let error = v.ubiquitousItemUploadingError {
        let e = error as NSError
        if e.domain == NSCocoaErrorDomain && e.code == 4355 { return false }
        throw error
    }
    try check(v.ubiquitousItemHasUnresolvedConflicts != true, "iCloud conflict")
    return v.isUbiquitousItem == true && v.ubiquitousItemIsUploaded == true &&
        v.ubiquitousItemIsUploading == false && v.ubiquitousItemHasUnresolvedConflicts == false &&
        v.ubiquitousItemDownloadingStatus == .current
}
func busy(_ src: URL) -> Bool {
    var pids = [Int32](repeating: 0, count: 128)
    let n = proc_listpidspath(UInt32(PROC_ALL_PIDS), 0, src.path, 0, &pids, 512)
    return n < 0 || n >= 512 || pids.prefix(Int(n)/4).contains { $0 != getpid() }
}
func hex(_ d: SHA256.Digest) -> String { d.map { String(format: "%02x", $0) }.joined() }
func output<T: Encodable>(_ value: T) throws {
    print(String(decoding: try JSONEncoder().encode(value), as: UTF8.self))
}
struct Item: Codable {
    let name: String
    let bytes: Int64
    let allocated: Int64
    let lastUsed: Int
    let identity: String
    let conflict: Bool
}
struct Request: Decodable {
    var item: Item?
    var id: String?
    var hash: String?
}
func pin(_ name: String) -> URL {
    let key = folder == "Downloads" || folder == "ZIPs" ? name : "\(folder)/\(name)"
    return state.appendingPathComponent("pins").appendingPathComponent(hex(SHA256.hash(data: Data(key.utf8))))
}
// st_blocks includes extents held by clones or snapshots. Only credit storage
// APFS confirms is private, using the same attribute as the recovery scanner.
func privateBytes(_ u: URL, _ s: stat) -> Int64 {
    var attrs = attrlist()
    attrs.bitmapcount = UInt16(ATTR_BIT_MAP_COUNT)
    attrs.commonattr = attrgroup_t(ATTR_CMN_RETURNED_ATTRS)
    attrs.forkattr = attrgroup_t(ATTR_CMNEXT_PRIVATESIZE)
    // uint32 length, five returned attribute masks, then the 64-bit private size.
    var result = [UInt32](repeating: 0, count: 8)
    let rc = result.withUnsafeMutableBytes { buffer in
        getattrlist(u.path, &attrs, buffer.baseAddress, buffer.count, UInt32(FSOPT_NOFOLLOW | FSOPT_ATTR_CMN_EXTENDED))
    }
    guard rc == 0, result[0] == 32, result[5] == attrs.forkattr else { return 0 }
    let size = UInt64(result[6]) | (UInt64(result[7]) << 32)
    return min(s.st_size, s.st_blocks * 512, Int64(clamping: size))
}
func entry(_ u: URL) throws -> Item? {
    let s = try info(u)
    let used = max(s.st_birthtimespec.tv_sec, s.st_mtimespec.tv_sec, s.st_atimespec.tv_sec)
    guard !u.lastPathComponent.hasPrefix("."), extensions.contains(u.pathExtension.lowercased()),
          s.st_mode & S_IFMT == S_IFREG, s.st_nlink == 1, s.st_flags == 0, s.st_uid == getuid(),
          s.st_size > 0, s.st_blocks > 0, package || used < time(nil) - 30 * 86400,
          !fm.isUbiquitousItem(at: u), !fm.fileExists(atPath: pin(u.lastPathComponent).path),
          (try u.resourceValues(forKeys: [.tagNamesKey])).tagNames?.isEmpty != false else { return nil }
    let allocated = privateBytes(u,s)
    if folder == "ZIPs" && allocated < 50_000_000 { return nil }
    return Item(name: u.lastPathComponent, bytes: s.st_size, allocated: allocated,
                lastUsed: used, identity: fingerprint(s),
                conflict: fm.fileExists(atPath: archive.appendingPathComponent(u.lastPathComponent).path))
}
func record(_ event: String, _ id: String, _ src: URL, _ bytes: Int64, _ hash: String) throws {
    if id.isEmpty { return }
    let row: [String: Any] = ["at": ISO8601DateFormatter().string(from: Date()), "id": id,
        "event": event, "name": src.lastPathComponent, "folder": folder, "bytes": bytes, "hash": hash]
    let fd = open(state.appendingPathComponent("events.jsonl").path,
                  O_WRONLY | O_APPEND | O_CREAT | O_NOFOLLOW, 0o600)
    try check(fd >= 0, "Cannot open journal")
    let file = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
    try file.write(contentsOf: JSONSerialization.data(withJSONObject: row) + Data([10]))
    try file.synchronize()
}
func move(_ src: URL, _ dst: URL, _ expected: String, _ id: String) throws {
    try directory(src.deletingLastPathComponent())
    try directory(dst.deletingLastPathComponent())
    let fd = open(src.path, O_RDONLY | O_NOFOLLOW | O_EXLOCK | O_NONBLOCK)
    try check(fd >= 0, "Source locked or unreadable")
    defer { close(fd) }
    var s = stat()
    try check(fstat(fd, &s) == 0 && fingerprint(s) == expected, "Source changed")
    try check(!busy(src), "File in use")
    let sum = try digest(src)
    let hash = hex(sum)
    try record("started", id, src, s.st_size, hash)
    try check(clonefile(src.path, dst.path, UInt32(CLONE_NOFOLLOW)) == 0,
              "Exclusive APFS clone failed: \(String(cString: strerror(errno)))")
    // APFS updates the source ctime when it starts sharing blocks.
    let cloned = try info(src)
    try check(cloned.st_ino == s.st_ino && cloned.st_dev == s.st_dev && cloned.st_size == s.st_size &&
        cloned.st_mtimespec.tv_sec == s.st_mtimespec.tv_sec && cloned.st_mtimespec.tv_nsec == s.st_mtimespec.tv_nsec &&
        cloned.st_nlink == 1 && cloned.st_flags == s.st_flags, "Source changed during clone")
    let copy = try info(dst)
    // Large packages can take longer than a small video on a slow uplink.
    let deadline = Date().addingTimeInterval(min(21600,900+Double(s.st_size)/250000))
    var delay = 0.15
    while try !uploaded(dst) {
        try check(Date() < deadline, "Upload timed out; original retained")
        Thread.sleep(forTimeInterval: delay)
        delay = min(2, delay * 1.5)
    }
    try check(try digest(dst) == sum && digest(src) == sum, "SHA-256 mismatch")
    try directory(dst.deletingLastPathComponent())
    try directory(src.deletingLastPathComponent())
    try check(!busy(src) && !fm.fileExists(atPath: pin(src.lastPathComponent).path), "File opened or pinned during upload")
    try record("verified", id, src, s.st_size, hash)
    let final = try info(dst)
    try check(try final.st_ino == copy.st_ino && final.st_dev == copy.st_dev &&
        final.st_size == s.st_size && final.st_mode & S_IFMT == S_IFREG &&
        uploaded(dst) && fingerprint(info(src)) == fingerprint(cloned), "File changed during upload")
    try check(unlink(src.path) == 0, "Could not remove verified original")
    try record("moved", id, src, s.st_size, hash)
    try release(src,dst,id,s.st_size,hash)
}
func release(_ src: URL, _ dst: URL, _ id: String, _ size: Int64, _ hash: String) throws {
    let until = Date().addingTimeInterval(60)
    var delay = 0.05
    while true {
        do { try fm.evictUbiquitousItem(at: dst); break }
        catch {
            let underlying = (error as NSError).userInfo[NSUnderlyingErrorKey] as? NSError
            guard underlying?.domain == NSPOSIXErrorDomain, underlying?.code == Int(EBUSY),
                  Date() < until, try uploaded(dst) else { throw error }
            Thread.sleep(forTimeInterval: 1)
        }
    }
    while true {
        let v = try URL(fileURLWithPath: dst.path).resourceValues(forKeys: keys)
        let blocks = try info(dst).st_blocks
        if v.ubiquitousItemDownloadingStatus == .notDownloaded && v.ubiquitousItemIsUploaded == true &&
            v.ubiquitousItemHasUnresolvedConflicts == false && blocks == 0 { break }
        try check(Date() < until, "Moved; space release not confirmed")
        Thread.sleep(forTimeInterval: delay)
        delay = min(0.5, delay * 2)
    }
    try record(package ? "stored" : "released", id, src, size, hash)
}

func restore(_ src: URL, _ dst: URL, _ size: Int64, _ hash: String?) throws {
    try directory(src.deletingLastPathComponent())
    try directory(dst.deletingLastPathComponent())
    let s = try info(src)
    try check(s.st_mode & S_IFMT == S_IFREG && s.st_size == size && s.st_nlink == 1 &&
              !fm.fileExists(atPath: dst.path), "Archive changed or original path occupied")
    let v = try src.resourceValues(forKeys: keys)
    try check(v.ubiquitousItemIsUploaded == true && v.ubiquitousItemHasUnresolvedConflicts == false,
              "Cannot confirm cloud copy")
    try fm.startDownloadingUbiquitousItem(at: src)
    let deadline = Date().addingTimeInterval(min(21600,900+Double(size)/250000))
    while try !uploaded(src) {
        try check(Date() < deadline, "Download timed out")
        Thread.sleep(forTimeInterval: 1)
    }
    let sum = try digest(src)
    try check(hash == nil || hash == hex(sum), "Archive checksum changed")
    try check(clonefile(src.path, dst.path, UInt32(CLONE_NOFOLLOW)) == 0, "Cannot restore without overwriting")
    try check(try info(dst).st_size == size && digest(dst) == sum, "Restored copy needs review")
}

func run() throws {
    try check(CommandLine.arguments.count <= 3 && (["Downloads","Desktop","Movies"].contains(folder) || zip),
              "Invalid archive folder")
    let args = Array(CommandLine.arguments.dropFirst().prefix(1))
    try directory(cloud)
    try check(fm.ubiquityIdentityToken != nil && fm.isUbiquitousItem(at: cloud), "iCloud Drive unavailable")
    if args == ["test"] && CommandLine.arguments.count == 2 {
        let name = "room-test-\(UUID().uuidString).mov"
        let src = source.appendingPathComponent(name), dst = cloud.appendingPathComponent(name)
        try directory(source)
        let data = Data(repeating: 42, count: 1048576)
        try data.write(to: src, options: .withoutOverwriting)
        try move(src, dst, fingerprint(info(src)), "")
        try restore(dst, src, Int64(data.count), hex(SHA256.hash(data: data)))
        try check(try Data(contentsOf: src) == data, "Restore failed")
        try fm.removeItem(at: src)
        try fm.removeItem(at: dst)
        print("Disposable file restored byte-for-byte and cleaned up")
        return
    }
    try directory(source)
    try check(!fm.isUbiquitousItem(at: source), "Source folder is already managed by iCloud")
    let room = archive.deletingLastPathComponent()
    for u in [room, archive] where fm.fileExists(atPath: u.path) { try directory(u) }
    if args == ["inventory"] {
        let urls = try fm.contentsOfDirectory(at: source, includingPropertiesForKeys: nil, options: .skipsHiddenFiles)
        try output(try urls.filter { extensions.contains($0.pathExtension.lowercased()) }.compactMap { url -> Item? in
            do {
                guard let item = try entry(url), item.conflict || !busy(url) else { return nil }
                return item
            } catch {
                var s = stat()
                if lstat(url.path,&s) != 0 && errno == ENOENT { return nil }
                throw error
            }
        })
        return
    }
    let request = try JSONDecoder().decode(Request.self, from: FileHandle.standardInput.readDataToEndOfFile())
    guard let item = request.item, let id = request.id, !id.isEmpty,
          !item.name.contains("/"), !item.name.contains("\0"), !item.name.hasPrefix("."),
          extensions.contains((item.name as NSString).pathExtension.lowercased())
          else { throw Failure(description: "Invalid file") }
    try directory(state)
    let src = source.appendingPathComponent(item.name), dst = archive.appendingPathComponent(item.name)
    if args == ["release"] {
        let s = try info(dst)
        try check(s.st_mode & S_IFMT == S_IFREG && s.st_nlink == 1 && s.st_size == item.bytes &&
                  !fm.fileExists(atPath: src.path) && !busy(dst) && !fm.fileExists(atPath: pin(item.name).path),
                  "Archive changed, busy or pinned")
        try check(try uploaded(dst) && hex(digest(dst)) == request.hash && uploaded(dst), "Cannot confirm uploaded copy")
        try release(src,dst,id,item.bytes,request.hash!)
        return
    }
    if args == ["restore"] {
        try restore(dst, src, item.bytes, request.hash)
        if !package { try record("restored", id, src, item.bytes, request.hash ?? "") }
        return
    }
    guard args == ["move"], let current = try entry(src), current.identity == item.identity,
          current.allocated > 0, current.allocated == item.allocated, !current.conflict,
          folder != "ZIPs" || current.allocated >= 50_000_000 else {
        throw Failure(description: "Source changed, protected or no longer private")
    }
    try directory(room, create: true)
    try directory(archive, create: true)
    try move(src,dst,item.identity,id)
}
do { try run() } catch { print("Stopped: \(error)"); exit(1) }
