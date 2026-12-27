/// How large a file is, in words: as the server and the desktop app say it (`formatBytes` in
/// `apps/desktop/src/format.ts`), where 1 KB is 1024 bytes. The system's own style counts by 1000, so a file at the
/// server's limit of 500 MB would show as 524 MB. `test/fixtures/file-sizes.json` holds the cases both run.
enum FileSize {
    static func text(_ bytes: Int64) -> String {
        guard bytes >= 1024 else { return "\(max(0, bytes)) B" }
        let (unit, name): (Double, String) =
            bytes < 1 << 20 ? (0x1p10, "KB") : bytes < 1 << 30 ? (0x1p20, "MB") : (0x1p30, "GB")
        let tenths = Int64((Double(bytes) / unit * 10).rounded())
        return tenths % 10 == 0 ? "\(tenths / 10) \(name)" : "\(tenths / 10).\(tenths % 10) \(name)"
    }

    static func text(_ bytes: Int) -> String { text(Int64(bytes)) }
}
