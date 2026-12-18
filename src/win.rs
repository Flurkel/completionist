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
}
