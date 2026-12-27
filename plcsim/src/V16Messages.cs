using System.Runtime.Serialization;

// Wire format of the two V16 WCF operations used by the bridge. The application
// itself need not load any V16 binaries, including on V18/V20-only computers.
namespace BridgeV16 {
    static class Protocol {
        public const string NS="http://schemas.datacontract.org/2004/07/Siemens.Simatic.PlcSim.VplcApi.Types";
    }
    [DataContract(Namespace=Protocol.NS)]
    public sealed class ProcessValue {
        [DataMember] public ProcessValueAddress Address;
        [DataMember] public byte[] Value;
    }
    [DataContract(Namespace=Protocol.NS)]
    public sealed class ProcessValueAddress {
        [DataMember] public string Area="Input";
        [DataMember] public byte BitNumber;
        [DataMember] public ulong ByteOffset;
        [DataMember] public ulong DataBlockNumber;
        [DataMember] public string DataBlockSection="Classic";
        [DataMember] public bool IsBool;
        [DataMember] public bool IsPeripheral=true;
        [DataMember] public byte[] TagNameUtf8;
    }
    [DataContract(Namespace=Protocol.NS)]
    public enum SetValueResult {
        [EnumMember] Success, [EnumMember] AddressOutOfRange,
        [EnumMember] AddressPartiallyOutOfRange, [EnumMember] BitValueOutOfRange,
        [EnumMember] ServiceNotConnected, [EnumMember] SetTagValueError,
        [EnumMember] SetTagValueWarning
    }
}
