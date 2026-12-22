export interface Cipher { iv: string; ct: string; pad?: string }
export interface Entry {
  id: string; name: string; url: string; username: string; password: string; notes: string;
  updated: number; deleted?: boolean; pendingPassword?: string; // soft-delete so deletions sync across devices
}
export interface Pending { url: string; username: string; password: string }
export interface PasswordRules {
  minLength?: number
  maxLength?: number
  pattern?: string
  passwordRules?: string
}
