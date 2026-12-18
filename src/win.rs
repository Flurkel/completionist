//! Small pieces of Windows itself:
//! - the clipboard (the "Paste key" button reads the Steam key the player just copied), and
//! - Windows' Credential Manager, where the app keeps the Steam API key safely (encrypted by
//!   Windows for this user) instead of in a plain text file.
//!
//! On other systems these do nothing, and the key stays in settings.json.

/// The text on the clipboard (None when there is no text, or it can't be read).
#[cfg(windows)]
pub fn clipboard_text() -> Option<String> {
    use std::ffi::c_void;
    const CF_UNICODETEXT: u32 = 13;
    #[link(name = "user32")]
    unsafe extern "system" {
        fn OpenClipboard(owner: *mut c_void) -> i32;
        fn CloseClipboard() -> i32;
        fn GetClipboardData(format: u32) -> *mut c_void;
    }
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GlobalLock(memory: *mut c_void) -> *mut c_void;
        fn GlobalUnlock(memory: *mut c_void) -> i32;
        fn GlobalSize(memory: *mut c_void) -> usize;
    }
    // Another program can hold the clipboard for a moment: try a few times.
    let mut opened = false;
    for _ in 0..10 {
        // SAFETY: plain Win32 call; no window owner needed for reading.
        if unsafe { OpenClipboard(std::ptr::null_mut()) } != 0 {
            opened = true;
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    if !opened {
        return None;
    }
    let mut text = None;
    // SAFETY: the clipboard is open; the handle stays valid until CloseClipboard. We read at
    // most GlobalSize bytes and stop at the first 0, so we never read past the memory.
    unsafe {
        let handle = GetClipboardData(CF_UNICODETEXT);
        if !handle.is_null() {
            let ptr = GlobalLock(handle) as *const u16;
            if !ptr.is_null() {
                let max = GlobalSize(handle) / 2;
                let words = std::slice::from_raw_parts(ptr, max);
                let len = words.iter().position(|&w| w == 0).unwrap_or(max);
                text = Some(String::from_utf16_lossy(&words[..len]));
                GlobalUnlock(handle);
            }
        }
        CloseClipboard();
    }
    text
}

#[cfg(not(windows))]
pub fn clipboard_text() -> Option<String> {
    None
}

/// Windows' Credential Manager ("Windows Credentials" in the Control Panel).
#[cfg(windows)]
pub mod vault {
    use std::ffi::c_void;
    use std::ptr::null_mut;

    const CRED_TYPE_GENERIC: u32 = 1;
    const CRED_PERSIST_LOCAL_MACHINE: u32 = 2;

    #[repr(C)]
    struct FileTime {
        low: u32,
        high: u32,
    }

    /// CREDENTIALW from wincred.h.
    #[repr(C)]
    struct Credential {
        flags: u32,
        kind: u32,
        target_name: *mut u16,
        comment: *mut u16,
        last_written: FileTime,
        blob_size: u32,
        blob: *mut u8,
        persist: u32,
        attribute_count: u32,
        attributes: *mut c_void,
        target_alias: *mut u16,
        user_name: *mut u16,
    }

    #[link(name = "advapi32")]
    unsafe extern "system" {
        fn CredWriteW(credential: *const Credential, flags: u32) -> i32;
        fn CredReadW(target: *const u16, kind: u32, flags: u32, credential: *mut *mut Credential) -> i32;
        fn CredDeleteW(target: *const u16, kind: u32, flags: u32) -> i32;
        fn CredFree(buffer: *const c_void);
    }

    fn wide(text: &str) -> Vec<u16> {
        text.encode_utf16().chain(std::iter::once(0)).collect()
    }

    /// Saves (or replaces) a secret under this name.
    pub fn write(target: &str, secret: &str) -> Result<(), String> {
        let mut name = wide(target);
        let mut user = wide("Completionist");
        let mut blob = secret.as_bytes().to_vec();
        let credential = Credential {
            flags: 0,
            kind: CRED_TYPE_GENERIC,
            target_name: name.as_mut_ptr(),
            comment: null_mut(),
            last_written: FileTime { low: 0, high: 0 },
            blob_size: blob.len() as u32,
            blob: blob.as_mut_ptr(),
            persist: CRED_PERSIST_LOCAL_MACHINE,
            attribute_count: 0,
            attributes: null_mut(),
            target_alias: null_mut(),
            user_name: user.as_mut_ptr(),
        };
        // SAFETY: every pointer points into a Vec that lives until after the call.
        if unsafe { CredWriteW(&credential, 0) } != 0 {
            Ok(())
        } else {
            Err("Windows could not save the key in the Credential Manager.".into())
        }
    }

    /// The secret saved under this name (None when there is none).
    pub fn read(target: &str) -> Option<String> {
        let name = wide(target);
        let mut found: *mut Credential = null_mut();
        // SAFETY: Windows fills `found` with memory we must give back with CredFree.
        if unsafe { CredReadW(name.as_ptr(), CRED_TYPE_GENERIC, 0, &mut found) } == 0 || found.is_null() {
            return None;
        }
        // SAFETY: `found` is a valid credential until CredFree; the blob has blob_size bytes.
        let secret = unsafe {
            let c = &*found;
            let bytes = if c.blob.is_null() { &[][..] } else { std::slice::from_raw_parts(c.blob, c.blob_size as usize) };
            String::from_utf8(bytes.to_vec()).ok()
        };
        // SAFETY: given back exactly once.
        unsafe { CredFree(found as *const c_void) };
        secret
    }

    /// Removes the secret (nothing happens when there is none).
    pub fn delete(target: &str) {
        let name = wide(target);
        // SAFETY: plain Win32 call with a 0-terminated name.
        unsafe { CredDeleteW(name.as_ptr(), CRED_TYPE_GENERIC, 0) };
    }

    #[cfg(test)]
    mod tests {
        #[test]
        fn saves_reads_and_deletes() {
            let target = "Completionist/test-only";
            super::delete(target);
            assert_eq!(super::read(target), None);
            super::write(target, "0123456789ABCDEF0123456789ABCDEF").unwrap();
            assert_eq!(super::read(target).as_deref(), Some("0123456789ABCDEF0123456789ABCDEF"));
            super::write(target, "new").unwrap();
            assert_eq!(super::read(target).as_deref(), Some("new"));
            super::delete(target);
            assert_eq!(super::read(target), None);
        }
    }
}

#[cfg(not(windows))]
pub mod vault {
    pub fn write(_target: &str, _secret: &str) -> Result<(), String> {
        Err("No credential store on this system.".into())
    }
    pub fn read(_target: &str) -> Option<String> {
        None
    }
    pub fn delete(_target: &str) {}
}

// ---------- Steam on this computer (read only) ----------
// Steam writes the game you are playing in the registry, and keeps a small text file per
// installed game. Reading them needs no internet and no Steam request.

/// Reads a value under HKEY_CURRENT_USER\Software\Valve\Steam.
#[cfg(windows)]
mod registry {
    use std::ffi::c_void;
    use std::ptr::null_mut;

    // HKEY_CURRENT_USER: a "handle" with the value 0x80000001, sign-extended like Windows does.
    const HKEY_CURRENT_USER: isize = 0x8000_0001_u32 as i32 as isize;
    const RRF_RT_REG_SZ: u32 = 0x0000_0002;
    const RRF_RT_REG_DWORD: u32 = 0x0000_0010;
    const STEAM_KEY: &str = "Software\\Valve\\Steam";

    #[link(name = "advapi32")]
    unsafe extern "system" {
        fn RegGetValueW(key: isize, sub_key: *const u16, value: *const u16, flags: u32, kind: *mut u32, data: *mut c_void, size: *mut u32) -> i32;
    }

    fn wide(text: &str) -> Vec<u16> {
        text.encode_utf16().chain(std::iter::once(0)).collect()
    }

    pub fn number(value: &str) -> Option<u32> {
        let (key, name) = (wide(STEAM_KEY), wide(value));
        let mut data: u32 = 0;
        let mut size = std::mem::size_of::<u32>() as u32;
        // SAFETY: Windows writes at most `size` (4) bytes into `data`.
        let status = unsafe {
            RegGetValueW(HKEY_CURRENT_USER, key.as_ptr(), name.as_ptr(), RRF_RT_REG_DWORD, null_mut(), &mut data as *mut u32 as *mut c_void, &mut size)
        };
        (status == 0).then_some(data)
    }

    pub fn text(value: &str) -> Option<String> {
        let (key, name) = (wide(STEAM_KEY), wide(value));
        let mut size: u32 = 0;
        // SAFETY: the first call only asks how many bytes the text needs.
        let status = unsafe { RegGetValueW(HKEY_CURRENT_USER, key.as_ptr(), name.as_ptr(), RRF_RT_REG_SZ, null_mut(), null_mut(), &mut size) };
        if status != 0 || size == 0 || size > 64 * 1024 {
            return None;
        }
        let mut buf = vec![0u16; (size as usize).div_ceil(2)];
        let mut size_bytes = (buf.len() * 2) as u32;
        // SAFETY: the buffer has room for `size_bytes` bytes; Windows ends the text with a 0.
        let status = unsafe {
            RegGetValueW(HKEY_CURRENT_USER, key.as_ptr(), name.as_ptr(), RRF_RT_REG_SZ, null_mut(), buf.as_mut_ptr() as *mut c_void, &mut size_bytes)
        };
        if status != 0 {
            return None;
        }
        let len = buf.iter().position(|&w| w == 0).unwrap_or(buf.len());
        Some(String::from_utf16_lossy(&buf[..len]))
    }
}

/// Is Steam installed for this Windows user? (Then the app can see the running game and the
/// installed games without asking Steam's servers.)
pub fn steam_here() -> bool {
    steam_folder().is_some()
}

/// The Steam folder, like C:\Program Files (x86)\Steam.
#[cfg(windows)]
pub fn steam_folder() -> Option<std::path::PathBuf> {
    let path = registry::text("SteamPath")?;
    let path = std::path::PathBuf::from(path.replace('/', "\\"));
    path.is_dir().then_some(path)
}

#[cfg(not(windows))]
pub fn steam_folder() -> Option<std::path::PathBuf> {
    None
}

/// The game Steam is running right now (its app id), if any.
#[cfg(windows)]
pub fn running_game() -> Option<u32> {
    registry::number("RunningAppID").filter(|&id| id != 0)
}

#[cfg(not(windows))]
pub fn running_game() -> Option<u32> {
    None
}

/// The games installed on this computer: app id → size on disk (bytes). Empty without Steam.
pub fn installed_games() -> std::collections::BTreeMap<u32, u64> {
    let mut found = std::collections::BTreeMap::new();
    let Some(steam) = steam_folder() else { return found };
    let vdf = std::fs::read_to_string(steam.join("steamapps").join("libraryfolders.vdf")).unwrap_or_default();
    let mut folders: Vec<std::path::PathBuf> = vec![steam.clone()];
    for path in library_paths(&vdf) {
        let path = std::path::PathBuf::from(path);
        if !folders.contains(&path) {
            folders.push(path);
        }
    }
    for folder in folders {
        let Ok(entries) = std::fs::read_dir(folder.join("steamapps")) else { continue };
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if !(name.starts_with("appmanifest_") && name.ends_with(".acf")) {
                continue;
            }
            if let Ok(text) = std::fs::read_to_string(entry.path())
                && let Some((appid, size)) = installed_from_manifest(&text)
            {
                found.insert(appid, size);
            }
        }
    }
    found
}

/// The quoted words of one line of Steam's text files ("key"  "value"), with \\ read as \.
fn quoted(line: &str) -> Vec<String> {
    let mut words = Vec::new();
    let mut chars = line.chars();
    while let Some(c) = chars.next() {
        if c != '"' {
            continue;
        }
        let mut word = String::new();
        while let Some(c) = chars.next() {
            match c {
                '\\' => {
                    if let Some(next) = chars.next() {
                        word.push(next);
                    }
                }
                '"' => break,
                c => word.push(c),
            }
        }
        words.push(word);
    }
    words
}

/// The library folders in Steam's libraryfolders.vdf (every "path" line).
fn library_paths(vdf: &str) -> Vec<String> {
    vdf.lines()
        .map(quoted)
        .filter(|w| w.len() == 2 && w[0].eq_ignore_ascii_case("path"))
        .map(|w| w[1].clone())
        .collect()
}

/// (app id, size on disk) from an appmanifest_<id>.acf file, when the game is fully installed
/// (StateFlags has the "installed" bit, 4).
fn installed_from_manifest(acf: &str) -> Option<(u32, u64)> {
    let (mut appid, mut flags, mut size) = (None, 0u32, 0u64);
    for words in acf.lines().map(quoted).filter(|w| w.len() == 2) {
        match words[0].to_ascii_lowercase().as_str() {
            "appid" => appid = appid.or_else(|| words[1].parse().ok()),
            "stateflags" => flags = words[1].parse().unwrap_or(0),
            "sizeondisk" => size = words[1].parse().unwrap_or(0),
            _ => {}
        }
    }
    appid.filter(|_| flags & 4 != 0).map(|id| (id, size))
}

/// The first Steam API key (32 letters and numbers) in a text, like the clipboard.
pub fn find_key(text: &str) -> Option<String> {
    text.split(|c: char| !c.is_ascii_hexdigit())
        .find(|part| part.len() == 32)
        .map(str::to_string)
}

#[cfg(test)]
mod tests {
    #[test]
    fn finds_a_key() {
        assert_eq!(super::find_key("Key: 0123456789abcdef0123456789ABCDEF\r\n").as_deref(), Some("0123456789abcdef0123456789ABCDEF"));
        assert_eq!(super::find_key("no key here, 12345"), None);
        // 33 letters is not a key; neither is a longer run.
        assert_eq!(super::find_key(&"a".repeat(33)), None);
    }

    #[test]
    fn reads_steam_library_files() {
        let vdf = r#""libraryfolders"
{
	"0"
	{
		"path"		"C:\\Program Files (x86)\\Steam"
		"label"		""
		"apps"
		{
			"228980"		"406164032"
		}
	}
	"1"
	{
		"path"		"D:\\SteamLibrary"
	}
}"#;
        assert_eq!(super::library_paths(vdf), vec!["C:\\Program Files (x86)\\Steam", "D:\\SteamLibrary"]);
        let acf = |flags: u32| {
            format!("\"AppState\"\n{{\n\t\"appid\"\t\t\"1290000\"\n\t\"name\"\t\t\"PowerWash \\\"Simulator\\\"\"\n\t\"StateFlags\"\t\t\"{flags}\"\n\t\"SizeOnDisk\"\t\t\"9876543210\"\n\t\"UserConfig\"\n\t{{\n\t\t\"language\"\t\t\"english\"\n\t}}\n}}")
        };
        assert_eq!(super::installed_from_manifest(&acf(4)), Some((1290000, 9_876_543_210)));
        // Being updated (4 + 2) is still installed; only downloading (1026 without 4) is not.
        assert_eq!(super::installed_from_manifest(&acf(6)), Some((1290000, 9_876_543_210)));
        assert_eq!(super::installed_from_manifest(&acf(1026)), None);
        assert_eq!(super::installed_from_manifest("nothing here"), None);
        assert_eq!(super::quoted(r#"  "name"  "A \"quoted\" game \\ ok" "#), vec!["name", "A \"quoted\" game \\ ok"]);
    }

    #[test]
    fn steam_on_this_computer_never_fails() {
        // Works with and without Steam installed: only checks nothing crashes.
        let _ = super::running_game();
        let installed = super::installed_games();
        assert!(installed.values().all(|&size| size < u64::MAX));
    }
}
