use soroban_sdk::{contracterror, contracttype, Address, BytesN, Symbol, Vec};
use stellar_accounts::verifiers::webauthn::WebAuthnSigData;

use crate::policy::LimitsP;

/// ML-DSA-65 public key length (FIPS 204).
pub const ML_DSA_65_PK: u32 = 1952;
/// ML-DSA-65 signature length (FIPS 204).
pub const ML_DSA_65_SIG: u32 = 3309;

/// A key that can sign for the owner.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum OwnerKey {
    /// A WebAuthn passkey: 65-byte uncompressed secp256r1 public key.
    Passkey(BytesN<65>),
    /// An Ed25519 key (a second device, the CLI, or a hardware wallet).
    Ed25519(BytesN<32>),
}

/// The proof that goes with an [`OwnerKey`].
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub enum OwnerProof {
    /// OpenZeppelin's WebAuthn signature format, unchanged.
    Passkey(WebAuthnSigData),
    Ed25519(BytesN<64>),
}

/// The `signature` argument of `__check_auth`.
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct OwnerSignature {
    /// Index into `Config::owners`.
    pub key: u32,
    pub proof: OwnerProof,
}

/// The struct whose XDR SHA-256 the owner signs. Binding the account
/// address stops a signature for one account being replayed on another
/// that shares the same passkey (for example the real account and its decoy).
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct OwnerAuthPreimage {
    pub account: Address,
    pub signature_payload: BytesN<32>,
}

/// One guardian's ML-DSA-65 signature over a [`GuardianAction`].
///
/// The format follows the shared Starseal / Perch / nido convention: the
/// guardian is identified by `sha256(public_key)`, the full key travels with
/// the signature, and signing is pure ML-DSA with context `nido-mldsa-v1`.
/// The signed message is the Lifeboat action digest (see `guardian.rs`).
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct GuardianSig {
    pub public_key: BytesN<1952>,
    pub signature: BytesN<3309>,
    /// Must be greater than the last nonce this guardian used.
    pub nonce: u64,
    /// The signature is refused after this ledger sequence.
    pub expiry_ledger: u32,
}

/// An Ed25519 signature by the freeze-only key over `GuardianAction::Freeze`.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FreezeKeySig {
    pub signature: BytesN<64>,
    pub nonce: u64,
    pub expiry_ledger: u32,
}

/// Who is freezing the account.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum FreezeAuth {
    /// Any owner key (for example a second device after a robbery).
    Owner,
    Guardian(GuardianSig),
    /// The freeze-only key held on the device, by the Copilot or the alert bot.
    FreezeKey(FreezeKeySig),
}

/// Every action a guardian (or the freeze-only key) can sign. The XDR of
/// this value is part of the signed digest, so a signature for one action
/// can never be used for another.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum GuardianAction {
    Veto(u64),
    Freeze,
    Unfreeze,
    Rescue(Vec<Address>),
    Approve(u64),
    VetoAdmin(u64),
    ApproveUpgrade(u64),
    ProposeRecovery(Vec<OwnerKey>),
    StartInheritance,
}

/// Spending limits (see `policy::LimitsP`). USD has 7 decimals; delays are seconds.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Limits {
    pub instant_cap: i128,
    pub contact_cap: i128,
    pub tier1_max: i128,
    pub tier2_max: i128,
    pub delay1: u64,
    pub delay2: u64,
    pub delay3: u64,
    pub two_guardian_above: i128,
}

impl Limits {
    pub fn p(&self) -> LimitsP {
        LimitsP {
            instant_cap: self.instant_cap,
            contact_cap: self.contact_cap,
            tier1_max: self.tier1_max,
            tier2_max: self.tier2_max,
            delay1: self.delay1,
            delay2: self.delay2,
            delay3: self.delay3,
            two_guardian_above: self.two_guardian_above,
        }
    }

    pub fn from_p(l: &LimitsP) -> Self {
        Limits {
            instant_cap: l.instant_cap,
            contact_cap: l.contact_cap,
            tier1_max: l.tier1_max,
            tier2_max: l.tier2_max,
            delay1: l.delay1,
            delay2: l.delay2,
            delay3: l.delay3,
            two_guardian_above: l.two_guardian_above,
        }
    }
}

/// The account configuration (instance storage). The constructor takes the
/// initial one, and the factory's salt commits to its hash.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Config {
    /// 1 to 3 owner keys.
    pub owners: Vec<OwnerKey>,
    /// `sha256(ML-DSA-65 public key)` of each guardian (1 to 3).
    pub guardians: Vec<BytesN<32>>,
    /// Ed25519 public key that may only call `freeze`.
    pub freeze_key: Option<BytesN<32>>,
    /// The only place a rescue can send funds.
    pub vault: Address,
    /// The only place inheritance can send funds.
    pub heir: Option<Address>,
    pub price_guard: Address,
    pub limits: Limits,
}

#[contracttype]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TransferStatus {
    Pending,
    Executed,
    Cancelled,
    Vetoed,
}

/// A transfer the owner queued because it was over the instant cap.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PendingTransfer {
    pub id: u64,
    pub asset: Address,
    pub to: Address,
    pub amount: i128,
    /// USD value at queue time (7 decimals); `None` = unpriced (+infinity).
    pub usd: Option<i128>,
    pub created_at: u64,
    pub executable_after: u64,
    pub expires_at: u64,
    pub status: TransferStatus,
}

/// A change that weakens protection, so it waits and can be vetoed.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum AdminChange {
    SetLimits(Limits),
    AddContact(Address),
    AddGuardian(BytesN<32>),
    RemoveGuardian(BytesN<32>),
    SetVault(Address),
    SetHeir(Option<Address>),
    SetAllowed(Address, Symbol, bool),
    SetPriceGuard(Address),
    SetFreezeKey(Option<BytesN<32>>),
    AddSchedule(ScheduleSpec),
    Upgrade(BytesN<32>),
    /// Proposed by a guardian when the owner lost every device.
    Recovery(Vec<OwnerKey>),
    /// Proposed by the owner alone; with a guardian it is instant.
    Unfreeze,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Proposer {
    Owner,
    Guardian(BytesN<32>),
}

#[contracttype]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ProposalStatus {
    Pending,
    Applied,
    Cancelled,
    Vetoed,
    /// Voided by a later freeze, unfreeze or recovery, or its guardian
    /// proposer was removed (see `drop_stale`).
    Stale,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Proposal {
    pub id: u64,
    pub change: AdminChange,
    pub proposer: Proposer,
    pub created_at: u64,
    pub apply_after: u64,
    pub status: ProposalStatus,
}

/// A recurring payment the owner committed through the delayed path.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ScheduleSpec {
    pub asset: Address,
    pub to: Address,
    /// Maximum amount per payment, in token base units.
    pub amount: i128,
    /// Seconds between payments (at least one day).
    pub interval: u64,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Schedule {
    pub id: u64,
    pub spec: ScheduleSpec,
    pub next_due: u64,
}

/// An inheritance claim started by a guardian after owner inactivity.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct InheritanceClaim {
    pub started_at: u64,
    pub executable_after: u64,
    pub started_by: BytesN<32>,
}

/// A read-only summary for apps and the indexer.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Status {
    pub frozen: bool,
    pub freeze_changed_at: u64,
    pub instant_spent_24h: i128,
    pub contact_spent_24h: i128,
    pub instant_left: i128,
    pub contact_left: i128,
    pub open_transfers: u32,
    pub open_proposals: u32,
    pub last_owner_activity: u64,
    /// When a started inheritance claim can pay out, if one is running.
    pub inheritance_after: Option<u64>,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    // configuration
    InvalidConfig = 1,
    InvalidLimits = 2,
    // owner auth
    UnknownOwnerKey = 10,
    WrongProofType = 11,
    // policy decisions in __check_auth
    Frozen = 20,
    OverInstantCap = 21,
    Unpriced = 22,
    NotAllowed = 23,
    ContractCreationDenied = 24,
    BadTransferArgs = 25,
    TransferNotFromAccount = 26,
    /// Too many open allowances to track (revoke one first).
    TooManyAllowances = 27,
    // guardian signatures
    UnknownGuardian = 30,
    StaleNonce = 31,
    SignatureExpired = 32,
    DuplicateGuardian = 33,
    NotEnoughGuardians = 34,
    NoFreezeKey = 35,
    GuardianCannotVetoOwnRemoval = 36,
    // queued transfers
    NoSuchTransfer = 40,
    NotPending = 41,
    TooEarly = 42,
    Expired = 43,
    TooManyOpen = 44,
    InvalidAmount = 45,
    EarlyApprovalBlocked = 46,
    // admin queue
    NoSuchProposal = 50,
    ProposalNotPending = 51,
    UpgradeNeedsGuardian = 52,
    NotTightening = 53,
    WrongProposer = 54,
    LastGuardian = 55,
    TooManyGuardians = 56,
    /// The proposal was made before a freeze, unfreeze or recovery that
    /// voids it. Re-propose it.
    ProposalStale = 57,
    /// The guardian who proposed this is no longer a guardian.
    ProposerNotGuardian = 58,
    /// `drop_stale` on a proposal that is still valid.
    ProposalNotStale = 59,
    // freeze
    NotFrozen = 60,
    AlreadyFrozen = 61,
    // schedules and inheritance
    NoSuchSchedule = 70,
    NotDue = 71,
    NoHeir = 72,
    OwnerStillActive = 73,
    NoClaim = 74,
    ClaimExists = 75,
    // vault
    /// The account to link doesn't name this vault as its rescue vault.
    NotThisVault = 80,
}

// ---- vault ----------------------------------------------------------------------

/// The vault: where rescues land. Never controlled by the phone alone.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct VaultConfig {
    /// The owner's passkey (or other owner key).
    pub owner: OwnerKey,
    /// `sha256` of the offline ML-DSA-65 recovery key (printed in the Recovery Kit).
    pub recovery_key: BytesN<32>,
    /// Guardians (key hashes) for the optional recovery+guardian path and inheritance.
    pub guardians: Vec<BytesN<32>>,
    /// If true, recovery key + one guardian may also withdraw (no owner).
    pub recovery_with_guardian: bool,
    /// The only address inheritance can pay.
    pub heir: Option<Address>,
}

/// Every action a vault signer can sign (part of the signed digest).
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum VaultAction {
    Withdraw(Address, Address, i128),
    SetHeir(Option<Address>),
    Heartbeat,
    StartInheritance,
    VetoInheritance,
    InheritNow(Vec<Address>),
    /// Count this account's owner activity as the vault owner's (`None` unlinks).
    LinkAccount(Option<Address>),
}

/// An owner-key approval of a vault action (nonce + expiry stop replays).
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct OwnerApproval {
    pub proof: OwnerProof,
    pub nonce: u64,
    pub expiry_ledger: u32,
}

/// The second key of a two-key vault withdrawal.
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub enum SecondKey {
    Owner(OwnerApproval),
    Guardian(GuardianSig),
}
