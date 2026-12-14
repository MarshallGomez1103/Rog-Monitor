/* Rog-Monitor GPU stress: a path tracer on Vulkan compute.
 *
 *   vk_pathtrace probe [--allow-cpu]
 *       prints one JSON line: the Vulkan device the stress would use, or why there is none
 *   vk_pathtrace run [--width W] [--height H] [--bounces B] [--allow-cpu] <counter-file>
 *       renders forever, writing the camera paths traced so far as a little-endian uint64 at
 *       offset 0 of <counter-file>; stops on SIGTERM
 *   vk_pathtrace check [--allow-cpu] [--width W] [--height H] [--frames N] [--ppm FILE]
 *       renders N frames, reads the image back and prints one JSON line with its average
 *       brightness and how many pixels are not finite (for the tests); --ppm also saves the
 *       picture
 *
 * The scene (about 40 000 triangles) and its BVH are built here on the CPU (binned SAH, at
 * most 4 triangles per leaf) and uploaded once. The shader (pathtrace.comp, embedded below as
 * SPIR-V) walks the BVH in software, so it runs on any Vulkan 1.0 GPU and never needs
 * ray-tracing cores or extensions. Work is cut into row slabs sized to about 15 ms each, so
 * the desktop stays responsive and no driver watchdog fires.
 *
 * No Vulkan headers are needed to build it: the few structures it uses are declared below
 * and the loader (libvulkan.so.1) is opened at run time, so the system C compiler is enough.
 * tests/test_vk_pathtrace.py checks every declaration against the real headers when they are
 * installed. Built once by rog_monitor.gpu_pathtrace; it needs no root and reads and writes
 * nothing but the counter file. A CPU (software) Vulkan device is refused unless --allow-cpu,
 * so a machine with no GPU driver never runs a slow fake. */
#define _POSIX_C_SOURCE 200809L
#include <dlfcn.h>
#include <fcntl.h>
#include <math.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>

/* ------------------------------------------------------------------ Vulkan declarations */
typedef uint32_t RmFlags;
typedef uint64_t RmHandle; /* non-dispatchable handles are 64-bit everywhere */
typedef void *RmDisp;      /* dispatchable handles are pointers */
typedef void (*RmVoidFn)(void);

enum {
  RM_SUCCESS = 0,
  RM_TIMEOUT = 2,
  RM_ST_APPLICATION_INFO = 0,
  RM_ST_INSTANCE_CREATE_INFO = 1,
  RM_ST_DEVICE_QUEUE_CREATE_INFO = 2,
  RM_ST_DEVICE_CREATE_INFO = 3,
  RM_ST_SUBMIT_INFO = 4,
  RM_ST_MEMORY_ALLOCATE_INFO = 5,
  RM_ST_FENCE_CREATE_INFO = 8,
  RM_ST_BUFFER_CREATE_INFO = 12,
  RM_ST_SHADER_MODULE_CREATE_INFO = 16,
  RM_ST_PIPELINE_SHADER_STAGE_CREATE_INFO = 18,
  RM_ST_COMPUTE_PIPELINE_CREATE_INFO = 29,
  RM_ST_PIPELINE_LAYOUT_CREATE_INFO = 30,
  RM_ST_DESCRIPTOR_SET_LAYOUT_CREATE_INFO = 32,
  RM_ST_DESCRIPTOR_POOL_CREATE_INFO = 33,
  RM_ST_DESCRIPTOR_SET_ALLOCATE_INFO = 34,
  RM_ST_WRITE_DESCRIPTOR_SET = 35,
  RM_ST_COMMAND_POOL_CREATE_INFO = 39,
  RM_ST_COMMAND_BUFFER_ALLOCATE_INFO = 40,
  RM_ST_COMMAND_BUFFER_BEGIN_INFO = 42,
  RM_ST_MEMORY_BARRIER = 46,
  RM_DEVICE_TYPE_OTHER = 0,
  RM_DEVICE_TYPE_INTEGRATED_GPU = 1,
  RM_DEVICE_TYPE_DISCRETE_GPU = 2,
  RM_DEVICE_TYPE_VIRTUAL_GPU = 3,
  RM_DEVICE_TYPE_CPU = 4,
  RM_QUEUE_COMPUTE_BIT = 0x2,
  RM_MEMORY_DEVICE_LOCAL = 0x1,
  RM_MEMORY_HOST_VISIBLE = 0x2,
  RM_MEMORY_HOST_COHERENT = 0x4,
  RM_BUFFER_USAGE_TRANSFER_SRC = 0x1,
  RM_BUFFER_USAGE_TRANSFER_DST = 0x2,
  RM_BUFFER_USAGE_STORAGE = 0x20,
  RM_SHARING_EXCLUSIVE = 0,
  RM_DESCRIPTOR_STORAGE_BUFFER = 7,
  RM_SHADER_STAGE_COMPUTE = 0x20,
  RM_PIPELINE_BIND_POINT_COMPUTE = 1,
  RM_COMMAND_BUFFER_LEVEL_PRIMARY = 0,
  RM_COMMAND_POOL_RESET_COMMAND_BUFFER = 0x2,
  RM_COMMAND_BUFFER_ONE_TIME_SUBMIT = 0x1,
  RM_STAGE_COMPUTE_SHADER = 0x800,
  RM_STAGE_TRANSFER = 0x1000,
  RM_STAGE_HOST = 0x4000,
  RM_ACCESS_SHADER_READ = 0x20,
  RM_ACCESS_SHADER_WRITE = 0x40,
  RM_ACCESS_TRANSFER_READ = 0x800,
  RM_ACCESS_TRANSFER_WRITE = 0x1000,
  RM_ACCESS_HOST_READ = 0x2000,
};

typedef struct {
  int32_t sType; const void *pNext; const char *pApplicationName; uint32_t applicationVersion;
  const char *pEngineName; uint32_t engineVersion; uint32_t apiVersion;
} RmApplicationInfo;
typedef struct {
  int32_t sType; const void *pNext; RmFlags flags; const RmApplicationInfo *pApplicationInfo;
  uint32_t enabledLayerCount; const char *const *ppEnabledLayerNames;
  uint32_t enabledExtensionCount; const char *const *ppEnabledExtensionNames;
} RmInstanceCreateInfo;
typedef struct {
  uint32_t apiVersion; uint32_t driverVersion; uint32_t vendorID; uint32_t deviceID;
  int32_t deviceType; char deviceName[256]; uint8_t pipelineCacheUUID[16];
  uint64_t limitsAndSparse[66]; /* VkPhysicalDeviceLimits + VkPhysicalDeviceSparseProperties */
} RmPhysicalDeviceProperties;
typedef struct { uint32_t width, height, depth; } RmExtent3D;
typedef struct {
  RmFlags queueFlags; uint32_t queueCount; uint32_t timestampValidBits; RmExtent3D minImageTransferGranularity;
} RmQueueFamilyProperties;
typedef struct { RmFlags propertyFlags; uint32_t heapIndex; } RmMemoryType;
typedef struct { uint64_t size; RmFlags flags; } RmMemoryHeap;
typedef struct {
  uint32_t memoryTypeCount; RmMemoryType memoryTypes[32]; uint32_t memoryHeapCount; RmMemoryHeap memoryHeaps[16];
} RmPhysicalDeviceMemoryProperties;
typedef struct {
  int32_t sType; const void *pNext; RmFlags flags; uint32_t queueFamilyIndex; uint32_t queueCount;
  const float *pQueuePriorities;
} RmDeviceQueueCreateInfo;
typedef struct {
  int32_t sType; const void *pNext; RmFlags flags; uint32_t queueCreateInfoCount;
  const RmDeviceQueueCreateInfo *pQueueCreateInfos; uint32_t enabledLayerCount;
  const char *const *ppEnabledLayerNames; uint32_t enabledExtensionCount;
  const char *const *ppEnabledExtensionNames; const void *pEnabledFeatures;
} RmDeviceCreateInfo;
typedef struct {
  int32_t sType; const void *pNext; RmFlags flags; uint64_t size; RmFlags usage; int32_t sharingMode;
  uint32_t queueFamilyIndexCount; const uint32_t *pQueueFamilyIndices;
} RmBufferCreateInfo;
typedef struct { uint64_t size; uint64_t alignment; uint32_t memoryTypeBits; } RmMemoryRequirements;
typedef struct { int32_t sType; const void *pNext; uint64_t allocationSize; uint32_t memoryTypeIndex; } RmMemoryAllocateInfo;
typedef struct { int32_t sType; const void *pNext; RmFlags flags; size_t codeSize; const uint32_t *pCode; } RmShaderModuleCreateInfo;
typedef struct {
  uint32_t binding; int32_t descriptorType; uint32_t descriptorCount; RmFlags stageFlags; const void *pImmutableSamplers;
} RmDescriptorSetLayoutBinding;
typedef struct {
  int32_t sType; const void *pNext; RmFlags flags; uint32_t bindingCount; const RmDescriptorSetLayoutBinding *pBindings;
} RmDescriptorSetLayoutCreateInfo;
typedef struct { RmFlags stageFlags; uint32_t offset; uint32_t size; } RmPushConstantRange;
typedef struct {
  int32_t sType; const void *pNext; RmFlags flags; uint32_t setLayoutCount; const RmHandle *pSetLayouts;
  uint32_t pushConstantRangeCount; const RmPushConstantRange *pPushConstantRanges;
} RmPipelineLayoutCreateInfo;
typedef struct {
  int32_t sType; const void *pNext; RmFlags flags; int32_t stage; RmHandle module; const char *pName;
  const void *pSpecializationInfo;
} RmPipelineShaderStageCreateInfo;
typedef struct {
  int32_t sType; const void *pNext; RmFlags flags; RmPipelineShaderStageCreateInfo stage; RmHandle layout;
  RmHandle basePipelineHandle; int32_t basePipelineIndex;
} RmComputePipelineCreateInfo;
typedef struct { int32_t type; uint32_t descriptorCount; } RmDescriptorPoolSize;
typedef struct {
  int32_t sType; const void *pNext; RmFlags flags; uint32_t maxSets; uint32_t poolSizeCount;
  const RmDescriptorPoolSize *pPoolSizes;
} RmDescriptorPoolCreateInfo;
typedef struct {
  int32_t sType; const void *pNext; RmHandle descriptorPool; uint32_t descriptorSetCount; const RmHandle *pSetLayouts;
} RmDescriptorSetAllocateInfo;
typedef struct { RmHandle buffer; uint64_t offset; uint64_t range; } RmDescriptorBufferInfo;
typedef struct {
  int32_t sType; const void *pNext; RmHandle dstSet; uint32_t dstBinding; uint32_t dstArrayElement;
  uint32_t descriptorCount; int32_t descriptorType; const void *pImageInfo;
  const RmDescriptorBufferInfo *pBufferInfo; const void *pTexelBufferView;
} RmWriteDescriptorSet;
typedef struct { int32_t sType; const void *pNext; RmFlags flags; uint32_t queueFamilyIndex; } RmCommandPoolCreateInfo;
typedef struct {
  int32_t sType; const void *pNext; RmHandle commandPool; int32_t level; uint32_t commandBufferCount;
} RmCommandBufferAllocateInfo;
typedef struct { int32_t sType; const void *pNext; RmFlags flags; const void *pInheritanceInfo; } RmCommandBufferBeginInfo;
typedef struct {
  int32_t sType; const void *pNext; uint32_t waitSemaphoreCount; const RmHandle *pWaitSemaphores;
  const RmFlags *pWaitDstStageMask; uint32_t commandBufferCount; const RmDisp *pCommandBuffers;
  uint32_t signalSemaphoreCount; const RmHandle *pSignalSemaphores;
} RmSubmitInfo;
typedef struct { int32_t sType; const void *pNext; RmFlags flags; } RmFenceCreateInfo;
typedef struct { int32_t sType; const void *pNext; RmFlags srcAccessMask; RmFlags dstAccessMask; } RmMemoryBarrier;
typedef struct { uint64_t srcOffset; uint64_t dstOffset; uint64_t size; } RmBufferCopy;

#define RM_API_1_0 (1u << 22)

/* ------------------------------------------------------------------ function table */
typedef RmVoidFn (*PFN_GetInstanceProcAddr)(RmDisp, const char *);
typedef RmVoidFn (*PFN_GetDeviceProcAddr)(RmDisp, const char *);

static struct {
  PFN_GetInstanceProcAddr GetInstanceProcAddr;
  int32_t (*CreateInstance)(const RmInstanceCreateInfo *, const void *, RmDisp *);
  void (*DestroyInstance)(RmDisp, const void *);
  int32_t (*EnumeratePhysicalDevices)(RmDisp, uint32_t *, RmDisp *);
  void (*GetPhysicalDeviceProperties)(RmDisp, RmPhysicalDeviceProperties *);
  void (*GetPhysicalDeviceQueueFamilyProperties)(RmDisp, uint32_t *, RmQueueFamilyProperties *);
  void (*GetPhysicalDeviceMemoryProperties)(RmDisp, RmPhysicalDeviceMemoryProperties *);
  int32_t (*CreateDevice)(RmDisp, const RmDeviceCreateInfo *, const void *, RmDisp *);
  PFN_GetDeviceProcAddr GetDeviceProcAddr;
  void (*DestroyDevice)(RmDisp, const void *);
  void (*GetDeviceQueue)(RmDisp, uint32_t, uint32_t, RmDisp *);
  int32_t (*CreateBuffer)(RmDisp, const RmBufferCreateInfo *, const void *, RmHandle *);
  void (*GetBufferMemoryRequirements)(RmDisp, RmHandle, RmMemoryRequirements *);
  int32_t (*AllocateMemory)(RmDisp, const RmMemoryAllocateInfo *, const void *, RmHandle *);
  int32_t (*BindBufferMemory)(RmDisp, RmHandle, RmHandle, uint64_t);
  int32_t (*MapMemory)(RmDisp, RmHandle, uint64_t, uint64_t, RmFlags, void **);
  void (*UnmapMemory)(RmDisp, RmHandle);
  int32_t (*CreateShaderModule)(RmDisp, const RmShaderModuleCreateInfo *, const void *, RmHandle *);
  int32_t (*CreateDescriptorSetLayout)(RmDisp, const RmDescriptorSetLayoutCreateInfo *, const void *, RmHandle *);
  int32_t (*CreatePipelineLayout)(RmDisp, const RmPipelineLayoutCreateInfo *, const void *, RmHandle *);
  int32_t (*CreateComputePipelines)(RmDisp, RmHandle, uint32_t, const RmComputePipelineCreateInfo *, const void *, RmHandle *);
  int32_t (*CreateDescriptorPool)(RmDisp, const RmDescriptorPoolCreateInfo *, const void *, RmHandle *);
  int32_t (*AllocateDescriptorSets)(RmDisp, const RmDescriptorSetAllocateInfo *, RmHandle *);
  void (*UpdateDescriptorSets)(RmDisp, uint32_t, const RmWriteDescriptorSet *, uint32_t, const void *);
  int32_t (*CreateCommandPool)(RmDisp, const RmCommandPoolCreateInfo *, const void *, RmHandle *);
  int32_t (*AllocateCommandBuffers)(RmDisp, const RmCommandBufferAllocateInfo *, RmDisp *);
  int32_t (*BeginCommandBuffer)(RmDisp, const RmCommandBufferBeginInfo *);
  int32_t (*EndCommandBuffer)(RmDisp);
  int32_t (*ResetCommandBuffer)(RmDisp, RmFlags);
  void (*CmdBindPipeline)(RmDisp, int32_t, RmHandle);
  void (*CmdBindDescriptorSets)(RmDisp, int32_t, RmHandle, uint32_t, uint32_t, const RmHandle *, uint32_t, const uint32_t *);
  void (*CmdPushConstants)(RmDisp, RmHandle, RmFlags, uint32_t, uint32_t, const void *);
  void (*CmdDispatch)(RmDisp, uint32_t, uint32_t, uint32_t);
  void (*CmdCopyBuffer)(RmDisp, RmHandle, RmHandle, uint32_t, const RmBufferCopy *);
  void (*CmdFillBuffer)(RmDisp, RmHandle, uint64_t, uint64_t, uint32_t);
  void (*CmdPipelineBarrier)(RmDisp, RmFlags, RmFlags, RmFlags, uint32_t, const RmMemoryBarrier *, uint32_t,
                             const void *, uint32_t, const void *);
  int32_t (*CreateFence)(RmDisp, const RmFenceCreateInfo *, const void *, RmHandle *);
  int32_t (*ResetFences)(RmDisp, uint32_t, const RmHandle *);
  int32_t (*WaitForFences)(RmDisp, uint32_t, const RmHandle *, uint32_t, uint64_t);
  int32_t (*QueueSubmit)(RmDisp, uint32_t, const RmSubmitInfo *, RmHandle);
  int32_t (*DeviceWaitIdle)(RmDisp);
} vk;

/* Function pointers are copied with memcpy: no cast between pointer types, no aliasing issue. */
#define LOAD_I(inst, name)                                              \
  do {                                                                  \
    RmVoidFn f_ = vk.GetInstanceProcAddr(inst, "vk" #name);             \
    memcpy(&vk.name, &f_, sizeof f_);                                   \
  } while (0)
#define LOAD_D(dev, name)                                               \
  do {                                                                  \
    RmVoidFn f_ = vk.GetDeviceProcAddr(dev, "vk" #name);                \
    memcpy(&vk.name, &f_, sizeof f_);                                   \
  } while (0)

/* ------------------------------------------------------------------ embedded SPIR-V */
/* BEGIN GENERATED SPIR-V (scripts/gen-pathtrace-spv.py from pathtrace.comp) */
static const uint32_t PATHTRACE_SPV[] = {
    0x07230203u, 0x00010000u, 0x0008000bu, 0x0000031cu, 0x00000000u, 0x00020011u, 0x00000001u, 0x0006000bu,
    0x00000001u, 0x4c534c47u, 0x6474732eu, 0x3035342eu, 0x00000000u, 0x0003000eu, 0x00000000u, 0x00000001u,
    0x0006000fu, 0x00000005u, 0x00000004u, 0x6e69616du, 0x00000000u, 0x00000217u, 0x00060010u, 0x00000004u,
    0x00000011u, 0x00000008u, 0x00000008u, 0x00000001u, 0x00030003u, 0x00000002u, 0x000001c2u, 0x00040005u,
    0x00000004u, 0x6e69616du, 0x00000000u, 0x00040005u, 0x00000008u, 0x28676370u, 0x00000000u, 0x00040005u,
    0x0000000cu, 0x28646e72u, 0x00000000u, 0x00090005u, 0x00000019u, 0x62616c73u, 0x33667628u, 0x3366763bu,
    0x3366763bu, 0x3366763bu, 0x3b31663bu, 0x003b3166u, 0x00030005u, 0x00000013u, 0x0000006fu, 0x00040005u,
    0x00000014u, 0x64766e69u, 0x00000000u, 0x00040005u, 0x00000015u, 0x6e696d62u, 0x00000000u, 0x00040005u,
    0x00000016u, 0x78616d62u, 0x00000000u, 0x00040005u, 0x00000017u, 0x78616d74u, 0x00000000u, 0x00040005u,
    0x00000018u, 0x61656e74u, 0x00000072u, 0x00070005u, 0x00000020u, 0x63617274u, 0x66762865u, 0x66763b33u,
    0x31753b33u, 0x0000003bu, 0x00030005u, 0x0000001du, 0x0000006fu, 0x00030005u, 0x0000001eu, 0x00000064u,
    0x00030005u, 0x0000001fu, 0x00746968u, 0x00050005u, 0x00000024u, 0x28796b73u, 0x3b336676u, 0x00000000u,
    0x00030005u, 0x00000023u, 0x00000064u, 0x00060005u, 0x00000027u, 0x69736f63u, 0x6944656eu, 0x66762872u,
    0x00003b33u, 0x00030005u, 0x00000026u, 0x0000006eu, 0x00030005u, 0x00000029u, 0x00000073u, 0x00040005u,
    0x0000002bu, 0x64656573u, 0x00000000u, 0x00030005u, 0x00000032u, 0x00000077u, 0x00030005u, 0x0000004bu,
    0x00003074u, 0x00030005u, 0x00000051u, 0x00003174u, 0x00030005u, 0x00000057u, 0x00006f6cu, 0x00030005u,
    0x0000005bu, 0x00006968u, 0x00040005u, 0x0000006cu, 0x72616674u, 0x00000000u, 0x00040005u, 0x0000007cu,
    0x65666173u, 0x00000000u, 0x00040005u, 0x000000a0u, 0x64766e69u, 0x00000000u, 0x00030005u, 0x000000a5u,
    0x00000074u, 0x00030005u, 0x000000aau, 0x00007073u, 0x00030005u, 0x000000acu, 0x0000006eu, 0x00040005u,
    0x000000b1u, 0x65646f4eu, 0x00000000u, 0x00050006u, 0x000000b1u, 0x00000000u, 0x6e696d62u, 0x00000000u,
    0x00060006u, 0x000000b1u, 0x00000001u, 0x7466656cu, 0x73726946u, 0x00000074u, 0x00050006u, 0x000000b1u,
    0x00000002u, 0x78616d62u, 0x00000000u, 0x00050006u, 0x000000b1u, 0x00000003u, 0x6e756f63u, 0x00000074u,
    0x00030005u, 0x000000b3u, 0x0000646eu, 0x00040005u, 0x000000b4u, 0x65646f4eu, 0x00000000u, 0x00050006u,
    0x000000b4u, 0x00000000u, 0x6e696d62u, 0x00000000u, 0x00060006u, 0x000000b4u, 0x00000001u, 0x7466656cu,
    0x73726946u, 0x00000074u, 0x00050006u, 0x000000b4u, 0x00000002u, 0x78616d62u, 0x00000000u, 0x00050006u,
    0x000000b4u, 0x00000003u, 0x6e756f63u, 0x00000074u, 0x00040005u, 0x000000b6u, 0x65646f4eu, 0x00000073u,
    0x00050006u, 0x000000b6u, 0x00000000u, 0x65646f6eu, 0x00000073u, 0x00030005u, 0x000000b8u, 0x00000000u,
    0x00030005u, 0x000000cdu, 0x00000069u, 0x00030005u, 0x000000d7u, 0x00006974u, 0x00030005u, 0x000000dcu,
    0x00697254u, 0x00040006u, 0x000000dcu, 0x00000000u, 0x00003076u, 0x00040006u, 0x000000dcu, 0x00000001u,
    0x0074616du, 0x00040006u, 0x000000dcu, 0x00000002u, 0x00003165u, 0x00050006u, 0x000000dcu, 0x00000003u,
    0x30646170u, 0x00000000u, 0x00040006u, 0x000000dcu, 0x00000004u, 0x00003265u, 0x00050006u, 0x000000dcu,
    0x00000005u, 0x31646170u, 0x00000000u, 0x00030005u, 0x000000deu, 0x00007274u, 0x00030005u, 0x000000dfu,
    0x00697254u, 0x00040006u, 0x000000dfu, 0x00000000u, 0x00003076u, 0x00040006u, 0x000000dfu, 0x00000001u,
    0x0074616du, 0x00040006u, 0x000000dfu, 0x00000002u, 0x00003165u, 0x00050006u, 0x000000dfu, 0x00000003u,
    0x30646170u, 0x00000000u, 0x00040006u, 0x000000dfu, 0x00000004u, 0x00003265u, 0x00050006u, 0x000000dfu,
    0x00000005u, 0x31646170u, 0x00000000u, 0x00040005u, 0x000000e1u, 0x73697254u, 0x00000000u, 0x00050006u,
    0x000000e1u, 0x00000000u, 0x73697274u, 0x00000000u, 0x00030005u, 0x000000e3u, 0x00000000u, 0x00030005u,
    0x000000f6u, 0x00000070u, 0x00030005u, 0x000000fbu, 0x00746564u, 0x00030005u, 0x00000106u, 0x00766e69u,
    0x00030005u, 0x00000109u, 0x00000073u, 0x00030005u, 0x0000010eu, 0x00000075u, 0x00030005u, 0x0000011cu,
    0x00000071u, 0x00030005u, 0x00000121u, 0x00000076u, 0x00030005u, 0x00000134u, 0x00007474u, 0x00040005u,
    0x00000150u, 0x63617473u, 0x0000006bu, 0x00030005u, 0x00000156u, 0x00000061u, 0x00030005u, 0x00000159u,
    0x00000062u, 0x00030005u, 0x0000015du, 0x00006168u, 0x00030005u, 0x00000160u, 0x00006174u, 0x00040005u,
    0x00000161u, 0x61726170u, 0x0000006du, 0x00040005u, 0x00000163u, 0x61726170u, 0x0000006du, 0x00040005u,
    0x00000165u, 0x61726170u, 0x0000006du, 0x00040005u, 0x00000169u, 0x61726170u, 0x0000006du, 0x00040005u,
    0x0000016cu, 0x61726170u, 0x0000006du, 0x00040005u, 0x0000016eu, 0x61726170u, 0x0000006du, 0x00030005u,
    0x00000171u, 0x00006268u, 0x00030005u, 0x00000174u, 0x00006274u, 0x00040005u, 0x00000175u, 0x61726170u,
    0x0000006du, 0x00040005u, 0x00000177u, 0x61726170u, 0x0000006du, 0x00040005u, 0x00000179u, 0x61726170u,
    0x0000006du, 0x00040005u, 0x0000017cu, 0x61726170u, 0x0000006du, 0x00040005u, 0x0000017fu, 0x61726170u,
    0x0000006du, 0x00040005u, 0x00000181u, 0x61726170u, 0x0000006du, 0x00030005u, 0x0000018eu, 0x00000078u,
    0x00030005u, 0x000001b3u, 0x006e7573u, 0x00030005u, 0x000001b8u, 0x00000068u, 0x00040005u, 0x000001bfu,
    0x65736162u, 0x00000000u, 0x00030005u, 0x000001cbu, 0x00000073u, 0x00030005u, 0x000001dcu, 0x00003172u,
    0x00030005u, 0x000001deu, 0x00003272u, 0x00030005u, 0x000001e0u, 0x00696870u, 0x00030005u, 0x000001e4u,
    0x00000072u, 0x00030005u, 0x000001e7u, 0x00007075u, 0x00030005u, 0x000001f2u, 0x00007874u, 0x00030005u,
    0x000001f7u, 0x00007974u, 0x00030005u, 0x00000214u, 0x00000067u, 0x00080005u, 0x00000217u, 0x475f6c67u,
    0x61626f6cu, 0x766e496cu, 0x7461636fu, 0x496e6f69u, 0x00000044u, 0x00040005u, 0x0000021cu, 0x68737550u,
    0x00000000u, 0x00050006u, 0x0000021cu, 0x00000000u, 0x6d617266u, 0x00000065u, 0x00060006u, 0x0000021cu,
    0x00000001u, 0x4f776f72u, 0x65736666u, 0x00000074u, 0x00050006u, 0x0000021cu, 0x00000002u, 0x74646977u,
    0x00000068u, 0x00050006u, 0x0000021cu, 0x00000003u, 0x67696568u, 0x00007468u, 0x00050006u, 0x0000021cu,
    0x00000004u, 0x73776f72u, 0x00000000u, 0x00050006u, 0x0000021cu, 0x00000005u, 0x6e756f62u, 0x00736563u,
    0x00030005u, 0x0000021eu, 0x00006370u, 0x00030005u, 0x0000022fu, 0x00000079u, 0x00030005u, 0x0000023cu,
    0x00786469u, 0x00040005u, 0x0000024eu, 0x65707361u, 0x00007463u, 0x00030005u, 0x00000258u, 0x00007675u,
    0x00030005u, 0x00000274u, 0x00657965u, 0x00030005u, 0x00000278u, 0x00647766u, 0x00040005u, 0x0000027du,
    0x68676972u, 0x00000074u, 0x00030005u, 0x00000281u, 0x00007075u, 0x00040005u, 0x00000285u, 0x486e6174u,
    0x00666c61u, 0x00030005u, 0x00000287u, 0x0000006fu, 0x00030005u, 0x00000289u, 0x00000064u, 0x00030005u,
    0x0000029cu, 0x00726874u, 0x00030005u, 0x0000029eu, 0x006c6f63u, 0x00040005u, 0x000002a0u, 0x6e756f62u,
    0x00006563u, 0x00030005u, 0x000002aau, 0x00000074u, 0x00030005u, 0x000002abu, 0x00006974u, 0x00040005u,
    0x000002acu, 0x61726170u, 0x0000006du, 0x00040005u, 0x000002aeu, 0x61726170u, 0x0000006du, 0x00040005u,
    0x000002b0u, 0x61726170u, 0x0000006du, 0x00040005u, 0x000002b8u, 0x61726170u, 0x0000006du, 0x00030005u,
    0x000002bfu, 0x00007274u, 0x00030005u, 0x000002d0u, 0x0074614du, 0x00050006u, 0x000002d0u, 0x00000000u,
    0x65626c61u, 0x00006f64u, 0x00060006u, 0x000002d0u, 0x00000001u, 0x73696d65u, 0x6e6f6973u, 0x00000000u,
    0x00030005u, 0x000002d2u, 0x0000006du, 0x00030005u, 0x000002d3u, 0x0074614du, 0x00050006u, 0x000002d3u,
    0x00000000u, 0x65626c61u, 0x00006f64u, 0x00060006u, 0x000002d3u, 0x00000001u, 0x73696d65u, 0x6e6f6973u,
    0x00000000u, 0x00040005u, 0x000002d5u, 0x7374614du, 0x00000000u, 0x00050006u, 0x000002d5u, 0x00000000u,
    0x7374616du, 0x00000000u, 0x00030005u, 0x000002d7u, 0x00000000u, 0x00030005u, 0x000002e9u, 0x006d726eu,
    0x00040005u, 0x00000301u, 0x61726170u, 0x0000006du, 0x00040005u, 0x0000030cu, 0x75636341u, 0x0000006du,
    0x00050006u, 0x0000030cu, 0x00000000u, 0x75636361u, 0x0000006du, 0x00030005u, 0x0000030eu, 0x00000000u,
    0x00050048u, 0x000000b4u, 0x00000000u, 0x00000023u, 0x00000000u, 0x00050048u, 0x000000b4u, 0x00000001u,
    0x00000023u, 0x0000000cu, 0x00050048u, 0x000000b4u, 0x00000002u, 0x00000023u, 0x00000010u, 0x00050048u,
    0x000000b4u, 0x00000003u, 0x00000023u, 0x0000001cu, 0x00040047u, 0x000000b5u, 0x00000006u, 0x00000020u,
    0x00030047u, 0x000000b6u, 0x00000003u, 0x00040048u, 0x000000b6u, 0x00000000u, 0x00000018u, 0x00050048u,
    0x000000b6u, 0x00000000u, 0x00000023u, 0x00000000u, 0x00030047u, 0x000000b8u, 0x00000018u, 0x00040047u,
    0x000000b8u, 0x00000021u, 0x00000000u, 0x00040047u, 0x000000b8u, 0x00000022u, 0x00000000u, 0x00050048u,
    0x000000dfu, 0x00000000u, 0x00000023u, 0x00000000u, 0x00050048u, 0x000000dfu, 0x00000001u, 0x00000023u,
    0x0000000cu, 0x00050048u, 0x000000dfu, 0x00000002u, 0x00000023u, 0x00000010u, 0x00050048u, 0x000000dfu,
    0x00000003u, 0x00000023u, 0x0000001cu, 0x00050048u, 0x000000dfu, 0x00000004u, 0x00000023u, 0x00000020u,
    0x00050048u, 0x000000dfu, 0x00000005u, 0x00000023u, 0x0000002cu, 0x00040047u, 0x000000e0u, 0x00000006u,
    0x00000030u, 0x00030047u, 0x000000e1u, 0x00000003u, 0x00040048u, 0x000000e1u, 0x00000000u, 0x00000018u,
    0x00050048u, 0x000000e1u, 0x00000000u, 0x00000023u, 0x00000000u, 0x00030047u, 0x000000e3u, 0x00000018u,
    0x00040047u, 0x000000e3u, 0x00000021u, 0x00000001u, 0x00040047u, 0x000000e3u, 0x00000022u, 0x00000000u,
    0x00040047u, 0x00000217u, 0x0000000bu, 0x0000001cu, 0x00030047u, 0x0000021cu, 0x00000002u, 0x00050048u,
    0x0000021cu, 0x00000000u, 0x00000023u, 0x00000000u, 0x00050048u, 0x0000021cu, 0x00000001u, 0x00000023u,
    0x00000004u, 0x00050048u, 0x0000021cu, 0x00000002u, 0x00000023u, 0x00000008u, 0x00050048u, 0x0000021cu,
    0x00000003u, 0x00000023u, 0x0000000cu, 0x00050048u, 0x0000021cu, 0x00000004u, 0x00000023u, 0x00000010u,
    0x00050048u, 0x0000021cu, 0x00000005u, 0x00000023u, 0x00000014u, 0x00050048u, 0x000002d3u, 0x00000000u,
    0x00000023u, 0x00000000u, 0x00050048u, 0x000002d3u, 0x00000001u, 0x00000023u, 0x00000010u, 0x00040047u,
    0x000002d4u, 0x00000006u, 0x00000020u, 0x00030047u, 0x000002d5u, 0x00000003u, 0x00040048u, 0x000002d5u,
    0x00000000u, 0x00000018u, 0x00050048u, 0x000002d5u, 0x00000000u, 0x00000023u, 0x00000000u, 0x00030047u,
    0x000002d7u, 0x00000018u, 0x00040047u, 0x000002d7u, 0x00000021u, 0x00000002u, 0x00040047u, 0x000002d7u,
    0x00000022u, 0x00000000u, 0x00040047u, 0x0000030bu, 0x00000006u, 0x00000010u, 0x00030047u, 0x0000030cu,
    0x00000003u, 0x00050048u, 0x0000030cu, 0x00000000u, 0x00000023u, 0x00000000u, 0x00040047u, 0x0000030eu,
    0x00000021u, 0x00000003u, 0x00040047u, 0x0000030eu, 0x00000022u, 0x00000000u, 0x00040047u, 0x0000031bu,
    0x0000000bu, 0x00000019u, 0x00020013u, 0x00000002u, 0x00030021u, 0x00000003u, 0x00000002u, 0x00040015u,
    0x00000006u, 0x00000020u, 0x00000000u, 0x00030021u, 0x00000007u, 0x00000006u, 0x00030016u, 0x0000000au,
    0x00000020u, 0x00030021u, 0x0000000bu, 0x0000000au, 0x00040017u, 0x0000000eu, 0x0000000au, 0x00000003u,
    0x00040020u, 0x0000000fu, 0x00000007u, 0x0000000eu, 0x00040020u, 0x00000010u, 0x00000007u, 0x0000000au,
    0x00020014u, 0x00000011u, 0x00090021u, 0x00000012u, 0x00000011u, 0x0000000fu, 0x0000000fu, 0x0000000fu,
    0x0000000fu, 0x00000010u, 0x00000010u, 0x00040020u, 0x0000001bu, 0x00000007u, 0x00000006u, 0x00060021u,
    0x0000001cu, 0x0000000au, 0x0000000fu, 0x0000000fu, 0x0000001bu, 0x00040021u, 0x00000022u, 0x0000000eu,
    0x0000000fu, 0x00040020u, 0x0000002au, 0x00000006u, 0x00000006u, 0x0004003bu, 0x0000002au, 0x0000002bu,
    0x00000006u, 0x0004002bu, 0x00000006u, 0x0000002eu, 0x2c9277b5u, 0x0004002bu, 0x00000006u, 0x00000030u,
    0xac564b05u, 0x0004002bu, 0x00000006u, 0x00000035u, 0x0000001cu, 0x0004002bu, 0x00000006u, 0x00000037u,
    0x00000004u, 0x0004002bu, 0x00000006u, 0x0000003cu, 0x108ef2d9u, 0x0004002bu, 0x00000006u, 0x0000003fu,
    0x00000016u, 0x0004002bu, 0x0000000au, 0x00000047u, 0x2f800000u, 0x0004002bu, 0x00000006u, 0x0000005fu,
    0x00000000u, 0x0004002bu, 0x00000006u, 0x00000062u, 0x00000001u, 0x0004002bu, 0x00000006u, 0x00000066u,
    0x00000002u, 0x0004002bu, 0x0000000au, 0x00000069u, 0x00000000u, 0x0004002bu, 0x0000000au, 0x00000080u,
    0x2b8cbcccu, 0x0004002bu, 0x0000000au, 0x000000a1u, 0x3f800000u, 0x0004002bu, 0x0000000au, 0x000000a6u,
    0x7149f2cau, 0x0004002bu, 0x00000006u, 0x000000a7u, 0xffffffffu, 0x00040015u, 0x000000a8u, 0x00000020u,
    0x00000001u, 0x00040020u, 0x000000a9u, 0x00000007u, 0x000000a8u, 0x0004002bu, 0x000000a8u, 0x000000abu,
    0x00000000u, 0x0006001eu, 0x000000b1u, 0x0000000eu, 0x00000006u, 0x0000000eu, 0x00000006u, 0x00040020u,
    0x000000b2u, 0x00000007u, 0x000000b1u, 0x0006001eu, 0x000000b4u, 0x0000000eu, 0x00000006u, 0x0000000eu,
    0x00000006u, 0x0003001du, 0x000000b5u, 0x000000b4u, 0x0003001eu, 0x000000b6u, 0x000000b5u, 0x00040020u,
    0x000000b7u, 0x00000002u, 0x000000b6u, 0x0004003bu, 0x000000b7u, 0x000000b8u, 0x00000002u, 0x00040020u,
    0x000000bau, 0x00000002u, 0x000000b4u, 0x0004002bu, 0x000000a8u, 0x000000c0u, 0x00000001u, 0x0004002bu,
    0x000000a8u, 0x000000c3u, 0x00000002u, 0x0004002bu, 0x000000a8u, 0x000000c6u, 0x00000003u, 0x0008001eu,
    0x000000dcu, 0x0000000eu, 0x00000006u, 0x0000000eu, 0x00000006u, 0x0000000eu, 0x00000006u, 0x00040020u,
    0x000000ddu, 0x00000007u, 0x000000dcu, 0x0008001eu, 0x000000dfu, 0x0000000eu, 0x00000006u, 0x0000000eu,
    0x00000006u, 0x0000000eu, 0x00000006u, 0x0003001du, 0x000000e0u, 0x000000dfu, 0x0003001eu, 0x000000e1u,
    0x000000e0u, 0x00040020u, 0x000000e2u, 0x00000002u, 0x000000e1u, 0x0004003bu, 0x000000e2u, 0x000000e3u,
    0x00000002u, 0x00040020u, 0x000000e5u, 0x00000002u, 0x000000dfu, 0x0004002bu, 0x000000a8u, 0x000000f1u,
    0x00000004u, 0x0004002bu, 0x000000a8u, 0x000000f4u, 0x00000005u, 0x0004002bu, 0x0000000au, 0x0000013cu,
    0x38d1b717u, 0x0004002bu, 0x00000006u, 0x0000014du, 0x00000030u, 0x0004001cu, 0x0000014eu, 0x00000006u,
    0x0000014du, 0x00040020u, 0x0000014fu, 0x00000007u, 0x0000014eu, 0x00040020u, 0x0000015cu, 0x00000007u,
    0x00000011u, 0x00040020u, 0x00000166u, 0x00000002u, 0x0000000eu, 0x0004002bu, 0x000000a8u, 0x00000194u,
    0x00000030u, 0x0004002bu, 0x0000000au, 0x000001b4u, 0x3eea8a81u, 0x0004002bu, 0x0000000au, 0x000001b5u,
    0x3f507b1du, 0x0004002bu, 0x0000000au, 0x000001b6u, 0x3eb66bb9u, 0x0006002cu, 0x0000000eu, 0x000001b7u,
    0x000001b4u, 0x000001b5u, 0x000001b6u, 0x0004002bu, 0x0000000au, 0x000001bbu, 0x3f000000u, 0x0004002bu,
    0x0000000au, 0x000001c0u, 0x3f0ccccdu, 0x0004002bu, 0x0000000au, 0x000001c1u, 0x3f19999au, 0x0004002bu,
    0x0000000au, 0x000001c2u, 0x3f333333u, 0x0006002cu, 0x0000000eu, 0x000001c3u, 0x000001c0u, 0x000001c1u,
    0x000001c2u, 0x0004002bu, 0x0000000au, 0x000001c4u, 0x3e800000u, 0x0004002bu, 0x0000000au, 0x000001c5u,
    0x3ee66666u, 0x0004002bu, 0x0000000au, 0x000001c6u, 0x3f59999au, 0x0006002cu, 0x0000000eu, 0x000001c7u,
    0x000001c4u, 0x000001c5u, 0x000001c6u, 0x0004002bu, 0x0000000au, 0x000001d0u, 0x42800000u, 0x0004002bu,
    0x0000000au, 0x000001d3u, 0x40c00000u, 0x0004002bu, 0x0000000au, 0x000001d4u, 0x40accccdu, 0x0004002bu,
    0x0000000au, 0x000001d5u, 0x40933333u, 0x0006002cu, 0x0000000eu, 0x000001d6u, 0x000001d3u, 0x000001d4u,
    0x000001d5u, 0x0004002bu, 0x0000000au, 0x000001e1u, 0x40c90fdbu, 0x0004002bu, 0x0000000au, 0x000001ebu,
    0x3f7fbe77u, 0x0006002cu, 0x0000000eu, 0x000001edu, 0x00000069u, 0x000000a1u, 0x00000069u, 0x0006002cu,
    0x0000000eu, 0x000001eeu, 0x000000a1u, 0x00000069u, 0x00000069u, 0x00040017u, 0x000001efu, 0x00000011u,
    0x00000003u, 0x00040017u, 0x00000212u, 0x00000006u, 0x00000002u, 0x00040020u, 0x00000213u, 0x00000007u,
    0x00000212u, 0x00040017u, 0x00000215u, 0x00000006u, 0x00000003u, 0x00040020u, 0x00000216u, 0x00000001u,
    0x00000215u, 0x0004003bu, 0x00000216u, 0x00000217u, 0x00000001u, 0x0008001eu, 0x0000021cu, 0x00000006u,
    0x00000006u, 0x00000006u, 0x00000006u, 0x00000006u, 0x00000006u, 0x00040020u, 0x0000021du, 0x00000009u,
    0x0000021cu, 0x0004003bu, 0x0000021du, 0x0000021eu, 0x00000009u, 0x00040020u, 0x0000021fu, 0x00000009u,
    0x00000006u, 0x0004002bu, 0x00000006u, 0x00000245u, 0x00002635u, 0x0004002bu, 0x00000006u, 0x00000249u,
    0x0000187fu, 0x00040017u, 0x00000256u, 0x0000000au, 0x00000002u, 0x00040020u, 0x00000257u, 0x00000007u,
    0x00000256u, 0x0004002bu, 0x0000000au, 0x0000026cu, 0x40000000u, 0x0004002bu, 0x0000000au, 0x00000275u,
    0x41100000u, 0x0004002bu, 0x0000000au, 0x00000276u, 0xc2080000u, 0x0006002cu, 0x0000000eu, 0x00000277u,
    0x00000069u, 0x00000275u, 0x00000276u, 0x0006002cu, 0x0000000eu, 0x00000279u, 0x00000069u, 0x0000026cu,
    0x00000069u, 0x0004002bu, 0x0000000au, 0x00000286u, 0x3f1eb852u, 0x0006002cu, 0x0000000eu, 0x0000029du,
    0x000000a1u, 0x000000a1u, 0x000000a1u, 0x0006002cu, 0x0000000eu, 0x0000029fu, 0x00000069u, 0x00000069u,
    0x00000069u, 0x00040017u, 0x000002cfu, 0x0000000au, 0x00000004u, 0x0004001eu, 0x000002d0u, 0x000002cfu,
    0x000002cfu, 0x00040020u, 0x000002d1u, 0x00000007u, 0x000002d0u, 0x0004001eu, 0x000002d3u, 0x000002cfu,
    0x000002cfu, 0x0003001du, 0x000002d4u, 0x000002d3u, 0x0003001eu, 0x000002d5u, 0x000002d4u, 0x00040020u,
    0x000002d6u, 0x00000002u, 0x000002d5u, 0x0004003bu, 0x000002d6u, 0x000002d7u, 0x00000002u, 0x00040020u,
    0x000002dau, 0x00000002u, 0x000002d3u, 0x00040020u, 0x000002deu, 0x00000007u, 0x000002cfu, 0x0004002bu,
    0x0000000au, 0x000002feu, 0x3a83126fu, 0x0003001du, 0x0000030bu, 0x000002cfu, 0x0003001eu, 0x0000030cu,
    0x0000030bu, 0x00040020u, 0x0000030du, 0x00000002u, 0x0000030cu, 0x0004003bu, 0x0000030du, 0x0000030eu,
    0x00000002u, 0x00040020u, 0x00000315u, 0x00000002u, 0x000002cfu, 0x0004002bu, 0x00000006u, 0x0000031au,
    0x00000008u, 0x0006002cu, 0x00000215u, 0x0000031bu, 0x0000031au, 0x0000031au, 0x00000062u, 0x00050036u,
    0x00000002u, 0x00000004u, 0x00000000u, 0x00000003u, 0x000200f8u, 0x00000005u, 0x0004003bu, 0x00000213u,
    0x00000214u, 0x00000007u, 0x0004003bu, 0x0000001bu, 0x0000022fu, 0x00000007u, 0x0004003bu, 0x0000001bu,
    0x0000023cu, 0x00000007u, 0x0004003bu, 0x00000010u, 0x0000024eu, 0x00000007u, 0x0004003bu, 0x00000257u,
    0x00000258u, 0x00000007u, 0x0004003bu, 0x0000000fu, 0x00000274u, 0x00000007u, 0x0004003bu, 0x0000000fu,
    0x00000278u, 0x00000007u, 0x0004003bu, 0x0000000fu, 0x0000027du, 0x00000007u, 0x0004003bu, 0x0000000fu,
    0x00000281u, 0x00000007u, 0x0004003bu, 0x00000010u, 0x00000285u, 0x00000007u, 0x0004003bu, 0x0000000fu,
    0x00000287u, 0x00000007u, 0x0004003bu, 0x0000000fu, 0x00000289u, 0x00000007u, 0x0004003bu, 0x0000000fu,
    0x0000029cu, 0x00000007u, 0x0004003bu, 0x0000000fu, 0x0000029eu, 0x00000007u, 0x0004003bu, 0x0000001bu,
    0x000002a0u, 0x00000007u, 0x0004003bu, 0x00000010u, 0x000002aau, 0x00000007u, 0x0004003bu, 0x0000001bu,
    0x000002abu, 0x00000007u, 0x0004003bu, 0x0000000fu, 0x000002acu, 0x00000007u, 0x0004003bu, 0x0000000fu,
    0x000002aeu, 0x00000007u, 0x0004003bu, 0x0000001bu, 0x000002b0u, 0x00000007u, 0x0004003bu, 0x0000000fu,
    0x000002b8u, 0x00000007u, 0x0004003bu, 0x000000ddu, 0x000002bfu, 0x00000007u, 0x0004003bu, 0x000002d1u,
    0x000002d2u, 0x00000007u, 0x0004003bu, 0x0000000fu, 0x000002e9u, 0x00000007u, 0x0004003bu, 0x0000000fu,
    0x00000301u, 0x00000007u, 0x0004003du, 0x00000215u, 0x00000218u, 0x00000217u, 0x0007004fu, 0x00000212u,
    0x00000219u, 0x00000218u, 0x00000218u, 0x00000000u, 0x00000001u, 0x0003003eu, 0x00000214u, 0x00000219u,
    0x00050041u, 0x0000001bu, 0x0000021au, 0x00000214u, 0x0000005fu, 0x0004003du, 0x00000006u, 0x0000021bu,
    0x0000021au, 0x00050041u, 0x0000021fu, 0x00000220u, 0x0000021eu, 0x000000c3u, 0x0004003du, 0x00000006u,
    0x00000221u, 0x00000220u, 0x000500aeu, 0x00000011u, 0x00000222u, 0x0000021bu, 0x00000221u, 0x000400a8u,
    0x00000011u, 0x00000223u, 0x00000222u, 0x000300f7u, 0x00000225u, 0x00000000u, 0x000400fau, 0x00000223u,
    0x00000224u, 0x00000225u, 0x000200f8u, 0x00000224u, 0x00050041u, 0x0000001bu, 0x00000226u, 0x00000214u,
    0x00000062u, 0x0004003du, 0x00000006u, 0x00000227u, 0x00000226u, 0x00050041u, 0x0000021fu, 0x00000228u,
    0x0000021eu, 0x000000f1u, 0x0004003du, 0x00000006u, 0x00000229u, 0x00000228u, 0x000500aeu, 0x00000011u,
    0x0000022au, 0x00000227u, 0x00000229u, 0x000200f9u, 0x00000225u, 0x000200f8u, 0x00000225u, 0x000700f5u,
    0x00000011u, 0x0000022bu, 0x00000222u, 0x00000005u, 0x0000022au, 0x00000224u, 0x000300f7u, 0x0000022du,
    0x00000000u, 0x000400fau, 0x0000022bu, 0x0000022cu, 0x0000022du, 0x000200f8u, 0x0000022cu, 0x000100fdu,
    0x000200f8u, 0x0000022du, 0x00050041u, 0x0000001bu, 0x00000230u, 0x00000214u, 0x00000062u, 0x0004003du,
    0x00000006u, 0x00000231u, 0x00000230u, 0x00050041u, 0x0000021fu, 0x00000232u, 0x0000021eu, 0x000000c0u,
    0x0004003du, 0x00000006u, 0x00000233u, 0x00000232u, 0x00050080u, 0x00000006u, 0x00000234u, 0x00000231u,
    0x00000233u, 0x0003003eu, 0x0000022fu, 0x00000234u, 0x0004003du, 0x00000006u, 0x00000235u, 0x0000022fu,
    0x00050041u, 0x0000021fu, 0x00000236u, 0x0000021eu, 0x000000c6u, 0x0004003du, 0x00000006u, 0x00000237u,
    0x00000236u, 0x000500aeu, 0x00000011u, 0x00000238u, 0x00000235u, 0x00000237u, 0x000300f7u, 0x0000023au,
    0x00000000u, 0x000400fau, 0x00000238u, 0x00000239u, 0x0000023au, 0x000200f8u, 0x00000239u, 0x000100fdu,
    0x000200f8u, 0x0000023au, 0x0004003du, 0x00000006u, 0x0000023du, 0x0000022fu, 0x00050041u, 0x0000021fu,
    0x0000023eu, 0x0000021eu, 0x000000c3u, 0x0004003du, 0x00000006u, 0x0000023fu, 0x0000023eu, 0x00050084u,
    0x00000006u, 0x00000240u, 0x0000023du, 0x0000023fu, 0x00050041u, 0x0000001bu, 0x00000241u, 0x00000214u,
    0x0000005fu, 0x0004003du, 0x00000006u, 0x00000242u, 0x00000241u, 0x00050080u, 0x00000006u, 0x00000243u,
    0x00000240u, 0x00000242u, 0x0003003eu, 0x0000023cu, 0x00000243u, 0x0004003du, 0x00000006u, 0x00000244u,
    0x0000023cu, 0x00050084u, 0x00000006u, 0x00000246u, 0x00000244u, 0x00000245u, 0x00050041u, 0x0000021fu,
    0x00000247u, 0x0000021eu, 0x000000abu, 0x0004003du, 0x00000006u, 0x00000248u, 0x00000247u, 0x00050084u,
    0x00000006u, 0x0000024au, 0x00000248u, 0x00000249u, 0x00050080u, 0x00000006u, 0x0000024bu, 0x00000246u,
    0x0000024au, 0x00050080u, 0x00000006u, 0x0000024cu, 0x0000024bu, 0x00000062u, 0x0003003eu, 0x0000002bu,
    0x0000024cu, 0x00040039u, 0x00000006u, 0x0000024du, 0x00000008u, 0x00050041u, 0x0000021fu, 0x0000024fu,
    0x0000021eu, 0x000000c3u, 0x0004003du, 0x00000006u, 0x00000250u, 0x0000024fu, 0x00040070u, 0x0000000au,
    0x00000251u, 0x00000250u, 0x00050041u, 0x0000021fu, 0x00000252u, 0x0000021eu, 0x000000c6u, 0x0004003du,
    0x00000006u, 0x00000253u, 0x00000252u, 0x00040070u, 0x0000000au, 0x00000254u, 0x00000253u, 0x00050088u,
    0x0000000au, 0x00000255u, 0x00000251u, 0x00000254u, 0x0003003eu, 0x0000024eu, 0x00000255u, 0x00050041u,
    0x0000001bu, 0x00000259u, 0x00000214u, 0x0000005fu, 0x0004003du, 0x00000006u, 0x0000025au, 0x00000259u,
    0x00040070u, 0x0000000au, 0x0000025bu, 0x0000025au, 0x0004003du, 0x00000006u, 0x0000025cu, 0x0000022fu,
    0x00040070u, 0x0000000au, 0x0000025du, 0x0000025cu, 0x00050050u, 0x00000256u, 0x0000025eu, 0x0000025bu,
    0x0000025du, 0x00040039u, 0x0000000au, 0x0000025fu, 0x0000000cu, 0x00040039u, 0x0000000au, 0x00000260u,
    0x0000000cu, 0x00050050u, 0x00000256u, 0x00000261u, 0x0000025fu, 0x00000260u, 0x00050081u, 0x00000256u,
    0x00000262u, 0x0000025eu, 0x00000261u, 0x00050041u, 0x0000021fu, 0x00000263u, 0x0000021eu, 0x000000c3u,
    0x0004003du, 0x00000006u, 0x00000264u, 0x00000263u, 0x00040070u, 0x0000000au, 0x00000265u, 0x00000264u,
    0x00050041u, 0x0000021fu, 0x00000266u, 0x0000021eu, 0x000000c6u, 0x0004003du, 0x00000006u, 0x00000267u,
    0x00000266u, 0x00040070u, 0x0000000au, 0x00000268u, 0x00000267u, 0x00050050u, 0x00000256u, 0x00000269u,
    0x00000265u, 0x00000268u, 0x00050088u, 0x00000256u, 0x0000026au, 0x00000262u, 0x00000269u, 0x0003003eu,
    0x00000258u, 0x0000026au, 0x0004003du, 0x00000256u, 0x0000026bu, 0x00000258u, 0x0005008eu, 0x00000256u,
    0x0000026du, 0x0000026bu, 0x0000026cu, 0x00050050u, 0x00000256u, 0x0000026eu, 0x000000a1u, 0x000000a1u,
    0x00050083u, 0x00000256u, 0x0000026fu, 0x0000026du, 0x0000026eu, 0x0003003eu, 0x00000258u, 0x0000026fu,
    0x00050041u, 0x00000010u, 0x00000270u, 0x00000258u, 0x00000062u, 0x0004003du, 0x0000000au, 0x00000271u,
    0x00000270u, 0x0004007fu, 0x0000000au, 0x00000272u, 0x00000271u, 0x00050041u, 0x00000010u, 0x00000273u,
    0x00000258u, 0x00000062u, 0x0003003eu, 0x00000273u, 0x00000272u, 0x0003003eu, 0x00000274u, 0x00000277u,
    0x0004003du, 0x0000000eu, 0x0000027au, 0x00000274u, 0x00050083u, 0x0000000eu, 0x0000027bu, 0x00000279u,
    0x0000027au, 0x0006000cu, 0x0000000eu, 0x0000027cu, 0x00000001u, 0x00000045u, 0x0000027bu, 0x0003003eu,
    0x00000278u, 0x0000027cu, 0x0004003du, 0x0000000eu, 0x0000027eu, 0x00000278u, 0x0007000cu, 0x0000000eu,
    0x0000027fu, 0x00000001u, 0x00000044u, 0x000001edu, 0x0000027eu, 0x0006000cu, 0x0000000eu, 0x00000280u,
    0x00000001u, 0x00000045u, 0x0000027fu, 0x0003003eu, 0x0000027du, 0x00000280u, 0x0004003du, 0x0000000eu,
    0x00000282u, 0x00000278u, 0x0004003du, 0x0000000eu, 0x00000283u, 0x0000027du, 0x0007000cu, 0x0000000eu,
    0x00000284u, 0x00000001u, 0x00000044u, 0x00000282u, 0x00000283u, 0x0003003eu, 0x00000281u, 0x00000284u,
    0x0003003eu, 0x00000285u, 0x00000286u, 0x0004003du, 0x0000000eu, 0x00000288u, 0x00000274u, 0x0003003eu,
    0x00000287u, 0x00000288u, 0x0004003du, 0x0000000eu, 0x0000028au, 0x00000278u, 0x0004003du, 0x0000000eu,
    0x0000028bu, 0x0000027du, 0x00050041u, 0x00000010u, 0x0000028cu, 0x00000258u, 0x0000005fu, 0x0004003du,
    0x0000000au, 0x0000028du, 0x0000028cu, 0x0004003du, 0x0000000au, 0x0000028eu, 0x0000024eu, 0x00050085u,
    0x0000000au, 0x0000028fu, 0x0000028du, 0x0000028eu, 0x0004003du, 0x0000000au, 0x00000290u, 0x00000285u,
    0x00050085u, 0x0000000au, 0x00000291u, 0x0000028fu, 0x00000290u, 0x0005008eu, 0x0000000eu, 0x00000292u,
    0x0000028bu, 0x00000291u, 0x00050081u, 0x0000000eu, 0x00000293u, 0x0000028au, 0x00000292u, 0x0004003du,
    0x0000000eu, 0x00000294u, 0x00000281u, 0x00050041u, 0x00000010u, 0x00000295u, 0x00000258u, 0x00000062u,
    0x0004003du, 0x0000000au, 0x00000296u, 0x00000295u, 0x0004003du, 0x0000000au, 0x00000297u, 0x00000285u,
    0x00050085u, 0x0000000au, 0x00000298u, 0x00000296u, 0x00000297u, 0x0005008eu, 0x0000000eu, 0x00000299u,
    0x00000294u, 0x00000298u, 0x00050081u, 0x0000000eu, 0x0000029au, 0x00000293u, 0x00000299u, 0x0006000cu,
    0x0000000eu, 0x0000029bu, 0x00000001u, 0x00000045u, 0x0000029au, 0x0003003eu, 0x00000289u, 0x0000029bu,
    0x0003003eu, 0x0000029cu, 0x0000029du, 0x0003003eu, 0x0000029eu, 0x0000029fu, 0x0003003eu, 0x000002a0u,
    0x0000005fu, 0x000200f9u, 0x000002a1u, 0x000200f8u, 0x000002a1u, 0x000400f6u, 0x000002a3u, 0x000002a4u,
    0x00000000u, 0x000200f9u, 0x000002a5u, 0x000200f8u, 0x000002a5u, 0x0004003du, 0x00000006u, 0x000002a6u,
    0x000002a0u, 0x00050041u, 0x0000021fu, 0x000002a7u, 0x0000021eu, 0x000000f4u, 0x0004003du, 0x00000006u,
    0x000002a8u, 0x000002a7u, 0x000500b0u, 0x00000011u, 0x000002a9u, 0x000002a6u, 0x000002a8u, 0x000400fau,
    0x000002a9u, 0x000002a2u, 0x000002a3u, 0x000200f8u, 0x000002a2u, 0x0004003du, 0x0000000eu, 0x000002adu,
    0x00000287u, 0x0003003eu, 0x000002acu, 0x000002adu, 0x0004003du, 0x0000000eu, 0x000002afu, 0x00000289u,
    0x0003003eu, 0x000002aeu, 0x000002afu, 0x00070039u, 0x0000000au, 0x000002b1u, 0x00000020u, 0x000002acu,
    0x000002aeu, 0x000002b0u, 0x0004003du, 0x00000006u, 0x000002b2u, 0x000002b0u, 0x0003003eu, 0x000002abu,
    0x000002b2u, 0x0003003eu, 0x000002aau, 0x000002b1u, 0x0004003du, 0x00000006u, 0x000002b3u, 0x000002abu,
    0x000500aau, 0x00000011u, 0x000002b4u, 0x000002b3u, 0x000000a7u, 0x000300f7u, 0x000002b6u, 0x00000000u,
    0x000400fau, 0x000002b4u, 0x000002b5u, 0x000002b6u, 0x000200f8u, 0x000002b5u, 0x0004003du, 0x0000000eu,
    0x000002b7u, 0x0000029cu, 0x0004003du, 0x0000000eu, 0x000002b9u, 0x00000289u, 0x0003003eu, 0x000002b8u,
    0x000002b9u, 0x00050039u, 0x0000000eu, 0x000002bau, 0x00000024u, 0x000002b8u, 0x00050085u, 0x0000000eu,
    0x000002bbu, 0x000002b7u, 0x000002bau, 0x0004003du, 0x0000000eu, 0x000002bcu, 0x0000029eu, 0x00050081u,
    0x0000000eu, 0x000002bdu, 0x000002bcu, 0x000002bbu, 0x0003003eu, 0x0000029eu, 0x000002bdu, 0x000200f9u,
    0x000002a3u, 0x000200f8u, 0x000002b6u, 0x0004003du, 0x00000006u, 0x000002c0u, 0x000002abu, 0x00060041u,
    0x000000e5u, 0x000002c1u, 0x000000e3u, 0x000000abu, 0x000002c0u, 0x0004003du, 0x000000dfu, 0x000002c2u,
    0x000002c1u, 0x00050051u, 0x0000000eu, 0x000002c3u, 0x000002c2u, 0x00000000u, 0x00050041u, 0x0000000fu,
    0x000002c4u, 0x000002bfu, 0x000000abu, 0x0003003eu, 0x000002c4u, 0x000002c3u, 0x00050051u, 0x00000006u,
    0x000002c5u, 0x000002c2u, 0x00000001u, 0x00050041u, 0x0000001bu, 0x000002c6u, 0x000002bfu, 0x000000c0u,
    0x0003003eu, 0x000002c6u, 0x000002c5u, 0x00050051u, 0x0000000eu, 0x000002c7u, 0x000002c2u, 0x00000002u,
    0x00050041u, 0x0000000fu, 0x000002c8u, 0x000002bfu, 0x000000c3u, 0x0003003eu, 0x000002c8u, 0x000002c7u,
    0x00050051u, 0x00000006u, 0x000002c9u, 0x000002c2u, 0x00000003u, 0x00050041u, 0x0000001bu, 0x000002cau,
    0x000002bfu, 0x000000c6u, 0x0003003eu, 0x000002cau, 0x000002c9u, 0x00050051u, 0x0000000eu, 0x000002cbu,
    0x000002c2u, 0x00000004u, 0x00050041u, 0x0000000fu, 0x000002ccu, 0x000002bfu, 0x000000f1u, 0x0003003eu,
    0x000002ccu, 0x000002cbu, 0x00050051u, 0x00000006u, 0x000002cdu, 0x000002c2u, 0x00000005u, 0x00050041u,
    0x0000001bu, 0x000002ceu, 0x000002bfu, 0x000000f4u, 0x0003003eu, 0x000002ceu, 0x000002cdu, 0x00050041u,
    0x0000001bu, 0x000002d8u, 0x000002bfu, 0x000000c0u, 0x0004003du, 0x00000006u, 0x000002d9u, 0x000002d8u,
    0x00060041u, 0x000002dau, 0x000002dbu, 0x000002d7u, 0x000000abu, 0x000002d9u, 0x0004003du, 0x000002d3u,
    0x000002dcu, 0x000002dbu, 0x00050051u, 0x000002cfu, 0x000002ddu, 0x000002dcu, 0x00000000u, 0x00050041u,
    0x000002deu, 0x000002dfu, 0x000002d2u, 0x000000abu, 0x0003003eu, 0x000002dfu, 0x000002ddu, 0x00050051u,
    0x000002cfu, 0x000002e0u, 0x000002dcu, 0x00000001u, 0x00050041u, 0x000002deu, 0x000002e1u, 0x000002d2u,
    0x000000c0u, 0x0003003eu, 0x000002e1u, 0x000002e0u, 0x0004003du, 0x0000000eu, 0x000002e2u, 0x0000029cu,
    0x00050041u, 0x000002deu, 0x000002e3u, 0x000002d2u, 0x000000c0u, 0x0004003du, 0x000002cfu, 0x000002e4u,
    0x000002e3u, 0x0008004fu, 0x0000000eu, 0x000002e5u, 0x000002e4u, 0x000002e4u, 0x00000000u, 0x00000001u,
    0x00000002u, 0x00050085u, 0x0000000eu, 0x000002e6u, 0x000002e2u, 0x000002e5u, 0x0004003du, 0x0000000eu,
    0x000002e7u, 0x0000029eu, 0x00050081u, 0x0000000eu, 0x000002e8u, 0x000002e7u, 0x000002e6u, 0x0003003eu,
    0x0000029eu, 0x000002e8u, 0x00050041u, 0x0000000fu, 0x000002eau, 0x000002bfu, 0x000000c3u, 0x0004003du,
    0x0000000eu, 0x000002ebu, 0x000002eau, 0x00050041u, 0x0000000fu, 0x000002ecu, 0x000002bfu, 0x000000f1u,
    0x0004003du, 0x0000000eu, 0x000002edu, 0x000002ecu, 0x0007000cu, 0x0000000eu, 0x000002eeu, 0x00000001u,
    0x00000044u, 0x000002ebu, 0x000002edu, 0x0006000cu, 0x0000000eu, 0x000002efu, 0x00000001u, 0x00000045u,
    0x000002eeu, 0x0003003eu, 0x000002e9u, 0x000002efu, 0x0004003du, 0x0000000eu, 0x000002f0u, 0x000002e9u,
    0x0004003du, 0x0000000eu, 0x000002f1u, 0x00000289u, 0x00050094u, 0x0000000au, 0x000002f2u, 0x000002f0u,
    0x000002f1u, 0x000500bau, 0x00000011u, 0x000002f3u, 0x000002f2u, 0x00000069u, 0x000300f7u, 0x000002f5u,
    0x00000000u, 0x000400fau, 0x000002f3u, 0x000002f4u, 0x000002f5u, 0x000200f8u, 0x000002f4u, 0x0004003du,
    0x0000000eu, 0x000002f6u, 0x000002e9u, 0x0004007fu, 0x0000000eu, 0x000002f7u, 0x000002f6u, 0x0003003eu,
    0x000002e9u, 0x000002f7u, 0x000200f9u, 0x000002f5u, 0x000200f8u, 0x000002f5u, 0x0004003du, 0x0000000eu,
    0x000002f8u, 0x00000287u, 0x0004003du, 0x0000000eu, 0x000002f9u, 0x00000289u, 0x0004003du, 0x0000000au,
    0x000002fau, 0x000002aau, 0x0005008eu, 0x0000000eu, 0x000002fbu, 0x000002f9u, 0x000002fau, 0x00050081u,
    0x0000000eu, 0x000002fcu, 0x000002f8u, 0x000002fbu, 0x0004003du, 0x0000000eu, 0x000002fdu, 0x000002e9u,
    0x0005008eu, 0x0000000eu, 0x000002ffu, 0x000002fdu, 0x000002feu, 0x00050081u, 0x0000000eu, 0x00000300u,
    0x000002fcu, 0x000002ffu, 0x0003003eu, 0x00000287u, 0x00000300u, 0x0004003du, 0x0000000eu, 0x00000302u,
    0x000002e9u, 0x0003003eu, 0x00000301u, 0x00000302u, 0x00050039u, 0x0000000eu, 0x00000303u, 0x00000027u,
    0x00000301u, 0x0003003eu, 0x00000289u, 0x00000303u, 0x00050041u, 0x000002deu, 0x00000304u, 0x000002d2u,
    0x000000abu, 0x0004003du, 0x000002cfu, 0x00000305u, 0x00000304u, 0x0008004fu, 0x0000000eu, 0x00000306u,
    0x00000305u, 0x00000305u, 0x00000000u, 0x00000001u, 0x00000002u, 0x0004003du, 0x0000000eu, 0x00000307u,
    0x0000029cu, 0x00050085u, 0x0000000eu, 0x00000308u, 0x00000307u, 0x00000306u, 0x0003003eu, 0x0000029cu,
    0x00000308u, 0x000200f9u, 0x000002a4u, 0x000200f8u, 0x000002a4u, 0x0004003du, 0x00000006u, 0x00000309u,
    0x000002a0u, 0x00050080u, 0x00000006u, 0x0000030au, 0x00000309u, 0x000000c0u, 0x0003003eu, 0x000002a0u,
    0x0000030au, 0x000200f9u, 0x000002a1u, 0x000200f8u, 0x000002a3u, 0x0004003du, 0x00000006u, 0x0000030fu,
    0x0000023cu, 0x0004003du, 0x0000000eu, 0x00000310u, 0x0000029eu, 0x00050051u, 0x0000000au, 0x00000311u,
    0x00000310u, 0x00000000u, 0x00050051u, 0x0000000au, 0x00000312u, 0x00000310u, 0x00000001u, 0x00050051u,
    0x0000000au, 0x00000313u, 0x00000310u, 0x00000002u, 0x00070050u, 0x000002cfu, 0x00000314u, 0x00000311u,
    0x00000312u, 0x00000313u, 0x000000a1u, 0x00060041u, 0x00000315u, 0x00000316u, 0x0000030eu, 0x000000abu,
    0x0000030fu, 0x0004003du, 0x000002cfu, 0x00000317u, 0x00000316u, 0x00050081u, 0x000002cfu, 0x00000318u,
    0x00000317u, 0x00000314u, 0x00060041u, 0x00000315u, 0x00000319u, 0x0000030eu, 0x000000abu, 0x0000030fu,
    0x0003003eu, 0x00000319u, 0x00000318u, 0x000100fdu, 0x00010038u, 0x00050036u, 0x00000006u, 0x00000008u,
    0x00000000u, 0x00000007u, 0x000200f8u, 0x00000009u, 0x0004003bu, 0x0000001bu, 0x00000029u, 0x00000007u,
    0x0004003bu, 0x0000001bu, 0x00000032u, 0x00000007u, 0x0004003du, 0x00000006u, 0x0000002cu, 0x0000002bu,
    0x0003003eu, 0x00000029u, 0x0000002cu, 0x0004003du, 0x00000006u, 0x0000002du, 0x00000029u, 0x00050084u,
    0x00000006u, 0x0000002fu, 0x0000002du, 0x0000002eu, 0x00050080u, 0x00000006u, 0x00000031u, 0x0000002fu,
    0x00000030u, 0x0003003eu, 0x0000002bu, 0x00000031u, 0x0004003du, 0x00000006u, 0x00000033u, 0x00000029u,
    0x0004003du, 0x00000006u, 0x00000034u, 0x00000029u, 0x000500c2u, 0x00000006u, 0x00000036u, 0x00000034u,
    0x00000035u, 0x00050080u, 0x00000006u, 0x00000038u, 0x00000036u, 0x00000037u, 0x000500c2u, 0x00000006u,
    0x00000039u, 0x00000033u, 0x00000038u, 0x0004003du, 0x00000006u, 0x0000003au, 0x00000029u, 0x000500c6u,
    0x00000006u, 0x0000003bu, 0x00000039u, 0x0000003au, 0x00050084u, 0x00000006u, 0x0000003du, 0x0000003bu,
    0x0000003cu, 0x0003003eu, 0x00000032u, 0x0000003du, 0x0004003du, 0x00000006u, 0x0000003eu, 0x00000032u,
    0x000500c2u, 0x00000006u, 0x00000040u, 0x0000003eu, 0x0000003fu, 0x0004003du, 0x00000006u, 0x00000041u,
    0x00000032u, 0x000500c6u, 0x00000006u, 0x00000042u, 0x00000040u, 0x00000041u, 0x000200feu, 0x00000042u,
    0x00010038u, 0x00050036u, 0x0000000au, 0x0000000cu, 0x00000000u, 0x0000000bu, 0x000200f8u, 0x0000000du,
    0x00040039u, 0x00000006u, 0x00000045u, 0x00000008u, 0x00040070u, 0x0000000au, 0x00000046u, 0x00000045u,
    0x00050085u, 0x0000000au, 0x00000048u, 0x00000046u, 0x00000047u, 0x000200feu, 0x00000048u, 0x00010038u,
    0x00050036u, 0x00000011u, 0x00000019u, 0x00000000u, 0x00000012u, 0x00030037u, 0x0000000fu, 0x00000013u,
    0x00030037u, 0x0000000fu, 0x00000014u, 0x00030037u, 0x0000000fu, 0x00000015u, 0x00030037u, 0x0000000fu,
    0x00000016u, 0x00030037u, 0x00000010u, 0x00000017u, 0x00030037u, 0x00000010u, 0x00000018u, 0x000200f8u,
    0x0000001au, 0x0004003bu, 0x0000000fu, 0x0000004bu, 0x00000007u, 0x0004003bu, 0x0000000fu, 0x00000051u,
    0x00000007u, 0x0004003bu, 0x0000000fu, 0x00000057u, 0x00000007u, 0x0004003bu, 0x0000000fu, 0x0000005bu,
    0x00000007u, 0x0004003bu, 0x00000010u, 0x0000006cu, 0x00000007u, 0x0004003du, 0x0000000eu, 0x0000004cu,
    0x00000015u, 0x0004003du, 0x0000000eu, 0x0000004du, 0x00000013u, 0x00050083u, 0x0000000eu, 0x0000004eu,
    0x0000004cu, 0x0000004du, 0x0004003du, 0x0000000eu, 0x0000004fu, 0x00000014u, 0x00050085u, 0x0000000eu,
    0x00000050u, 0x0000004eu, 0x0000004fu, 0x0003003eu, 0x0000004bu, 0x00000050u, 0x0004003du, 0x0000000eu,
    0x00000052u, 0x00000016u, 0x0004003du, 0x0000000eu, 0x00000053u, 0x00000013u, 0x00050083u, 0x0000000eu,
    0x00000054u, 0x00000052u, 0x00000053u, 0x0004003du, 0x0000000eu, 0x00000055u, 0x00000014u, 0x00050085u,
    0x0000000eu, 0x00000056u, 0x00000054u, 0x00000055u, 0x0003003eu, 0x00000051u, 0x00000056u, 0x0004003du,
    0x0000000eu, 0x00000058u, 0x0000004bu, 0x0004003du, 0x0000000eu, 0x00000059u, 0x00000051u, 0x0007000cu,
    0x0000000eu, 0x0000005au, 0x00000001u, 0x00000025u, 0x00000058u, 0x00000059u, 0x0003003eu, 0x00000057u,
    0x0000005au, 0x0004003du, 0x0000000eu, 0x0000005cu, 0x0000004bu, 0x0004003du, 0x0000000eu, 0x0000005du,
    0x00000051u, 0x0007000cu, 0x0000000eu, 0x0000005eu, 0x00000001u, 0x00000028u, 0x0000005cu, 0x0000005du,
    0x0003003eu, 0x0000005bu, 0x0000005eu, 0x00050041u, 0x00000010u, 0x00000060u, 0x00000057u, 0x0000005fu,
    0x0004003du, 0x0000000au, 0x00000061u, 0x00000060u, 0x00050041u, 0x00000010u, 0x00000063u, 0x00000057u,
    0x00000062u, 0x0004003du, 0x0000000au, 0x00000064u, 0x00000063u, 0x0007000cu, 0x0000000au, 0x00000065u,
    0x00000001u, 0x00000028u, 0x00000061u, 0x00000064u, 0x00050041u, 0x00000010u, 0x00000067u, 0x00000057u,
    0x00000066u, 0x0004003du, 0x0000000au, 0x00000068u, 0x00000067u, 0x0007000cu, 0x0000000au, 0x0000006au,
    0x00000001u, 0x00000028u, 0x00000068u, 0x00000069u, 0x0007000cu, 0x0000000au, 0x0000006bu, 0x00000001u,
    0x00000028u, 0x00000065u, 0x0000006au, 0x0003003eu, 0x00000018u, 0x0000006bu, 0x00050041u, 0x00000010u,
    0x0000006du, 0x0000005bu, 0x0000005fu, 0x0004003du, 0x0000000au, 0x0000006eu, 0x0000006du, 0x00050041u,
    0x00000010u, 0x0000006fu, 0x0000005bu, 0x00000062u, 0x0004003du, 0x0000000au, 0x00000070u, 0x0000006fu,
    0x0007000cu, 0x0000000au, 0x00000071u, 0x00000001u, 0x00000025u, 0x0000006eu, 0x00000070u, 0x00050041u,
    0x00000010u, 0x00000072u, 0x0000005bu, 0x00000066u, 0x0004003du, 0x0000000au, 0x00000073u, 0x00000072u,
    0x0004003du, 0x0000000au, 0x00000074u, 0x00000017u, 0x0007000cu, 0x0000000au, 0x00000075u, 0x00000001u,
    0x00000025u, 0x00000073u, 0x00000074u, 0x0007000cu, 0x0000000au, 0x00000076u, 0x00000001u, 0x00000025u,
    0x00000071u, 0x00000075u, 0x0003003eu, 0x0000006cu, 0x00000076u, 0x0004003du, 0x0000000au, 0x00000077u,
    0x00000018u, 0x0004003du, 0x0000000au, 0x00000078u, 0x0000006cu, 0x000500bcu, 0x00000011u, 0x00000079u,
    0x00000077u, 0x00000078u, 0x000200feu, 0x00000079u, 0x00010038u, 0x00050036u, 0x0000000au, 0x00000020u,
    0x00000000u, 0x0000001cu, 0x00030037u, 0x0000000fu, 0x0000001du, 0x00030037u, 0x0000000fu, 0x0000001eu,
    0x00030037u, 0x0000001bu, 0x0000001fu, 0x000200f8u, 0x00000021u, 0x0004003bu, 0x0000000fu, 0x0000007cu,
    0x00000007u, 0x0004003bu, 0x00000010u, 0x00000082u, 0x00000007u, 0x0004003bu, 0x00000010u, 0x0000008du,
    0x00000007u, 0x0004003bu, 0x00000010u, 0x00000098u, 0x00000007u, 0x0004003bu, 0x0000000fu, 0x000000a0u,
    0x00000007u, 0x0004003bu, 0x00000010u, 0x000000a5u, 0x00000007u, 0x0004003bu, 0x000000a9u, 0x000000aau,
    0x00000007u, 0x0004003bu, 0x0000001bu, 0x000000acu, 0x00000007u, 0x0004003bu, 0x000000b2u, 0x000000b3u,
    0x00000007u, 0x0004003bu, 0x0000001bu, 0x000000cdu, 0x00000007u, 0x0004003bu, 0x0000001bu, 0x000000d7u,
    0x00000007u, 0x0004003bu, 0x000000ddu, 0x000000deu, 0x00000007u, 0x0004003bu, 0x0000000fu, 0x000000f6u,
    0x00000007u, 0x0004003bu, 0x00000010u, 0x000000fbu, 0x00000007u, 0x0004003bu, 0x00000010u, 0x00000106u,
    0x00000007u, 0x0004003bu, 0x0000000fu, 0x00000109u, 0x00000007u, 0x0004003bu, 0x00000010u, 0x0000010eu,
    0x00000007u, 0x0004003bu, 0x0000000fu, 0x0000011cu, 0x00000007u, 0x0004003bu, 0x00000010u, 0x00000121u,
    0x00000007u, 0x0004003bu, 0x00000010u, 0x00000134u, 0x00000007u, 0x0004003bu, 0x0000014fu, 0x00000150u,
    0x00000007u, 0x0004003bu, 0x0000001bu, 0x00000156u, 0x00000007u, 0x0004003bu, 0x0000001bu, 0x00000159u,
    0x00000007u, 0x0004003bu, 0x0000015cu, 0x0000015du, 0x00000007u, 0x0004003bu, 0x00000010u, 0x00000160u,
    0x00000007u, 0x0004003bu, 0x0000000fu, 0x00000161u, 0x00000007u, 0x0004003bu, 0x0000000fu, 0x00000163u,
    0x00000007u, 0x0004003bu, 0x0000000fu, 0x00000165u, 0x00000007u, 0x0004003bu, 0x0000000fu, 0x00000169u,
    0x00000007u, 0x0004003bu, 0x00000010u, 0x0000016cu, 0x00000007u, 0x0004003bu, 0x00000010u, 0x0000016eu,
    0x00000007u, 0x0004003bu, 0x0000015cu, 0x00000171u, 0x00000007u, 0x0004003bu, 0x00000010u, 0x00000174u,
    0x00000007u, 0x0004003bu, 0x0000000fu, 0x00000175u, 0x00000007u, 0x0004003bu, 0x0000000fu, 0x00000177u,
    0x00000007u, 0x0004003bu, 0x0000000fu, 0x00000179u, 0x00000007u, 0x0004003bu, 0x0000000fu, 0x0000017cu,
    0x00000007u, 0x0004003bu, 0x00000010u, 0x0000017fu, 0x00000007u, 0x0004003bu, 0x00000010u, 0x00000181u,
    0x00000007u, 0x0004003bu, 0x0000001bu, 0x0000018eu, 0x00000007u, 0x00050041u, 0x00000010u, 0x0000007du,
    0x0000001eu, 0x0000005fu, 0x0004003du, 0x0000000au, 0x0000007eu, 0x0000007du, 0x0006000cu, 0x0000000au,
    0x0000007fu, 0x00000001u, 0x00000004u, 0x0000007eu, 0x000500b8u, 0x00000011u, 0x00000081u, 0x0000007fu,
    0x00000080u, 0x000300f7u, 0x00000084u, 0x00000000u, 0x000400fau, 0x00000081u, 0x00000083u, 0x00000085u,
    0x000200f8u, 0x00000083u, 0x0003003eu, 0x00000082u, 0x00000080u, 0x000200f9u, 0x00000084u, 0x000200f8u,
    0x00000085u, 0x00050041u, 0x00000010u, 0x00000086u, 0x0000001eu, 0x0000005fu, 0x0004003du, 0x0000000au,
    0x00000087u, 0x00000086u, 0x0003003eu, 0x00000082u, 0x00000087u, 0x000200f9u, 0x00000084u, 0x000200f8u,
    0x00000084u, 0x0004003du, 0x0000000au, 0x00000088u, 0x00000082u, 0x00050041u, 0x00000010u, 0x00000089u,
    0x0000001eu, 0x00000062u, 0x0004003du, 0x0000000au, 0x0000008au, 0x00000089u, 0x0006000cu, 0x0000000au,
    0x0000008bu, 0x00000001u, 0x00000004u, 0x0000008au, 0x000500b8u, 0x00000011u, 0x0000008cu, 0x0000008bu,
    0x00000080u, 0x000300f7u, 0x0000008fu, 0x00000000u, 0x000400fau, 0x0000008cu, 0x0000008eu, 0x00000090u,
    0x000200f8u, 0x0000008eu, 0x0003003eu, 0x0000008du, 0x00000080u, 0x000200f9u, 0x0000008fu, 0x000200f8u,
    0x00000090u, 0x00050041u, 0x00000010u, 0x00000091u, 0x0000001eu, 0x00000062u, 0x0004003du, 0x0000000au,
    0x00000092u, 0x00000091u, 0x0003003eu, 0x0000008du, 0x00000092u, 0x000200f9u, 0x0000008fu, 0x000200f8u,
    0x0000008fu, 0x0004003du, 0x0000000au, 0x00000093u, 0x0000008du, 0x00050041u, 0x00000010u, 0x00000094u,
    0x0000001eu, 0x00000066u, 0x0004003du, 0x0000000au, 0x00000095u, 0x00000094u, 0x0006000cu, 0x0000000au,
    0x00000096u, 0x00000001u, 0x00000004u, 0x00000095u, 0x000500b8u, 0x00000011u, 0x00000097u, 0x00000096u,
    0x00000080u, 0x000300f7u, 0x0000009au, 0x00000000u, 0x000400fau, 0x00000097u, 0x00000099u, 0x0000009bu,
    0x000200f8u, 0x00000099u, 0x0003003eu, 0x00000098u, 0x00000080u, 0x000200f9u, 0x0000009au, 0x000200f8u,
    0x0000009bu, 0x00050041u, 0x00000010u, 0x0000009cu, 0x0000001eu, 0x00000066u, 0x0004003du, 0x0000000au,
    0x0000009du, 0x0000009cu, 0x0003003eu, 0x00000098u, 0x0000009du, 0x000200f9u, 0x0000009au, 0x000200f8u,
    0x0000009au, 0x0004003du, 0x0000000au, 0x0000009eu, 0x00000098u, 0x00060050u, 0x0000000eu, 0x0000009fu,
    0x00000088u, 0x00000093u, 0x0000009eu, 0x0003003eu, 0x0000007cu, 0x0000009fu, 0x0004003du, 0x0000000eu,
    0x000000a2u, 0x0000007cu, 0x00060050u, 0x0000000eu, 0x000000a3u, 0x000000a1u, 0x000000a1u, 0x000000a1u,
    0x00050088u, 0x0000000eu, 0x000000a4u, 0x000000a3u, 0x000000a2u, 0x0003003eu, 0x000000a0u, 0x000000a4u,
    0x0003003eu, 0x000000a5u, 0x000000a6u, 0x0003003eu, 0x0000001fu, 0x000000a7u, 0x0003003eu, 0x000000aau,
    0x000000abu, 0x0003003eu, 0x000000acu, 0x0000005fu, 0x000200f9u, 0x000000adu, 0x000200f8u, 0x000000adu,
    0x000400f6u, 0x000000afu, 0x000000b0u, 0x00000000u, 0x000200f9u, 0x000000aeu, 0x000200f8u, 0x000000aeu,
    0x0004003du, 0x00000006u, 0x000000b9u, 0x000000acu, 0x00060041u, 0x000000bau, 0x000000bbu, 0x000000b8u,
    0x000000abu, 0x000000b9u, 0x0004003du, 0x000000b4u, 0x000000bcu, 0x000000bbu, 0x00050051u, 0x0000000eu,
    0x000000bdu, 0x000000bcu, 0x00000000u, 0x00050041u, 0x0000000fu, 0x000000beu, 0x000000b3u, 0x000000abu,
    0x0003003eu, 0x000000beu, 0x000000bdu, 0x00050051u, 0x00000006u, 0x000000bfu, 0x000000bcu, 0x00000001u,
    0x00050041u, 0x0000001bu, 0x000000c1u, 0x000000b3u, 0x000000c0u, 0x0003003eu, 0x000000c1u, 0x000000bfu,
    0x00050051u, 0x0000000eu, 0x000000c2u, 0x000000bcu, 0x00000002u, 0x00050041u, 0x0000000fu, 0x000000c4u,
    0x000000b3u, 0x000000c3u, 0x0003003eu, 0x000000c4u, 0x000000c2u, 0x00050051u, 0x00000006u, 0x000000c5u,
    0x000000bcu, 0x00000003u, 0x00050041u, 0x0000001bu, 0x000000c7u, 0x000000b3u, 0x000000c6u, 0x0003003eu,
    0x000000c7u, 0x000000c5u, 0x00050041u, 0x0000001bu, 0x000000c8u, 0x000000b3u, 0x000000c6u, 0x0004003du,
    0x00000006u, 0x000000c9u, 0x000000c8u, 0x000500acu, 0x00000011u, 0x000000cau, 0x000000c9u, 0x0000005fu,
    0x000300f7u, 0x000000ccu, 0x00000000u, 0x000400fau, 0x000000cau, 0x000000cbu, 0x000000ccu, 0x000200f8u,
    0x000000cbu, 0x0003003eu, 0x000000cdu, 0x0000005fu, 0x000200f9u, 0x000000ceu, 0x000200f8u, 0x000000ceu,
    0x000400f6u, 0x000000d0u, 0x000000d1u, 0x00000000u, 0x000200f9u, 0x000000d2u, 0x000200f8u, 0x000000d2u,
    0x0004003du, 0x00000006u, 0x000000d3u, 0x000000cdu, 0x00050041u, 0x0000001bu, 0x000000d4u, 0x000000b3u,
    0x000000c6u, 0x0004003du, 0x00000006u, 0x000000d5u, 0x000000d4u, 0x000500b0u, 0x00000011u, 0x000000d6u,
    0x000000d3u, 0x000000d5u, 0x000400fau, 0x000000d6u, 0x000000cfu, 0x000000d0u, 0x000200f8u, 0x000000cfu,
    0x00050041u, 0x0000001bu, 0x000000d8u, 0x000000b3u, 0x000000c0u, 0x0004003du, 0x00000006u, 0x000000d9u,
    0x000000d8u, 0x0004003du, 0x00000006u, 0x000000dau, 0x000000cdu, 0x00050080u, 0x00000006u, 0x000000dbu,
    0x000000d9u, 0x000000dau, 0x0003003eu, 0x000000d7u, 0x000000dbu, 0x0004003du, 0x00000006u, 0x000000e4u,
    0x000000d7u, 0x00060041u, 0x000000e5u, 0x000000e6u, 0x000000e3u, 0x000000abu, 0x000000e4u, 0x0004003du,
    0x000000dfu, 0x000000e7u, 0x000000e6u, 0x00050051u, 0x0000000eu, 0x000000e8u, 0x000000e7u, 0x00000000u,
    0x00050041u, 0x0000000fu, 0x000000e9u, 0x000000deu, 0x000000abu, 0x0003003eu, 0x000000e9u, 0x000000e8u,
    0x00050051u, 0x00000006u, 0x000000eau, 0x000000e7u, 0x00000001u, 0x00050041u, 0x0000001bu, 0x000000ebu,
    0x000000deu, 0x000000c0u, 0x0003003eu, 0x000000ebu, 0x000000eau, 0x00050051u, 0x0000000eu, 0x000000ecu,
    0x000000e7u, 0x00000002u, 0x00050041u, 0x0000000fu, 0x000000edu, 0x000000deu, 0x000000c3u, 0x0003003eu,
    0x000000edu, 0x000000ecu, 0x00050051u, 0x00000006u, 0x000000eeu, 0x000000e7u, 0x00000003u, 0x00050041u,
    0x0000001bu, 0x000000efu, 0x000000deu, 0x000000c6u, 0x0003003eu, 0x000000efu, 0x000000eeu, 0x00050051u,
    0x0000000eu, 0x000000f0u, 0x000000e7u, 0x00000004u, 0x00050041u, 0x0000000fu, 0x000000f2u, 0x000000deu,
    0x000000f1u, 0x0003003eu, 0x000000f2u, 0x000000f0u, 0x00050051u, 0x00000006u, 0x000000f3u, 0x000000e7u,
    0x00000005u, 0x00050041u, 0x0000001bu, 0x000000f5u, 0x000000deu, 0x000000f4u, 0x0003003eu, 0x000000f5u,
    0x000000f3u, 0x0004003du, 0x0000000eu, 0x000000f7u, 0x0000001eu, 0x00050041u, 0x0000000fu, 0x000000f8u,
    0x000000deu, 0x000000f1u, 0x0004003du, 0x0000000eu, 0x000000f9u, 0x000000f8u, 0x0007000cu, 0x0000000eu,
    0x000000fau, 0x00000001u, 0x00000044u, 0x000000f7u, 0x000000f9u, 0x0003003eu, 0x000000f6u, 0x000000fau,
    0x00050041u, 0x0000000fu, 0x000000fcu, 0x000000deu, 0x000000c3u, 0x0004003du, 0x0000000eu, 0x000000fdu,
    0x000000fcu, 0x0004003du, 0x0000000eu, 0x000000feu, 0x000000f6u, 0x00050094u, 0x0000000au, 0x000000ffu,
    0x000000fdu, 0x000000feu, 0x0003003eu, 0x000000fbu, 0x000000ffu, 0x0004003du, 0x0000000au, 0x00000100u,
    0x000000fbu, 0x0006000cu, 0x0000000au, 0x00000101u, 0x00000001u, 0x00000004u, 0x00000100u, 0x000500b8u,
    0x00000011u, 0x00000102u, 0x00000101u, 0x00000080u, 0x000300f7u, 0x00000104u, 0x00000000u, 0x000400fau,
    0x00000102u, 0x00000103u, 0x00000104u, 0x000200f8u, 0x00000103u, 0x000200f9u, 0x000000d1u, 0x000200f8u,
    0x00000104u, 0x0004003du, 0x0000000au, 0x00000107u, 0x000000fbu, 0x00050088u, 0x0000000au, 0x00000108u,
    0x000000a1u, 0x00000107u, 0x0003003eu, 0x00000106u, 0x00000108u, 0x0004003du, 0x0000000eu, 0x0000010au,
    0x0000001du, 0x00050041u, 0x0000000fu, 0x0000010bu, 0x000000deu, 0x000000abu, 0x0004003du, 0x0000000eu,
    0x0000010cu, 0x0000010bu, 0x00050083u, 0x0000000eu, 0x0000010du, 0x0000010au, 0x0000010cu, 0x0003003eu,
    0x00000109u, 0x0000010du, 0x0004003du, 0x0000000eu, 0x0000010fu, 0x00000109u, 0x0004003du, 0x0000000eu,
    0x00000110u, 0x000000f6u, 0x00050094u, 0x0000000au, 0x00000111u, 0x0000010fu, 0x00000110u, 0x0004003du,
    0x0000000au, 0x00000112u, 0x00000106u, 0x00050085u, 0x0000000au, 0x00000113u, 0x00000111u, 0x00000112u,
    0x0003003eu, 0x0000010eu, 0x00000113u, 0x0004003du, 0x0000000au, 0x00000114u, 0x0000010eu, 0x000500b8u,
    0x00000011u, 0x00000115u, 0x00000114u, 0x00000069u, 0x0004003du, 0x0000000au, 0x00000116u, 0x0000010eu,
    0x000500bau, 0x00000011u, 0x00000117u, 0x00000116u, 0x000000a1u, 0x000500a6u, 0x00000011u, 0x00000118u,
    0x00000115u, 0x00000117u, 0x000300f7u, 0x0000011au, 0x00000000u, 0x000400fau, 0x00000118u, 0x00000119u,
    0x0000011au, 0x000200f8u, 0x00000119u, 0x000200f9u, 0x000000d1u, 0x000200f8u, 0x0000011au, 0x0004003du,
    0x0000000eu, 0x0000011du, 0x00000109u, 0x00050041u, 0x0000000fu, 0x0000011eu, 0x000000deu, 0x000000c3u,
    0x0004003du, 0x0000000eu, 0x0000011fu, 0x0000011eu, 0x0007000cu, 0x0000000eu, 0x00000120u, 0x00000001u,
    0x00000044u, 0x0000011du, 0x0000011fu, 0x0003003eu, 0x0000011cu, 0x00000120u, 0x0004003du, 0x0000000eu,
    0x00000122u, 0x0000001eu, 0x0004003du, 0x0000000eu, 0x00000123u, 0x0000011cu, 0x00050094u, 0x0000000au,
    0x00000124u, 0x00000122u, 0x00000123u, 0x0004003du, 0x0000000au, 0x00000125u, 0x00000106u, 0x00050085u,
    0x0000000au, 0x00000126u, 0x00000124u, 0x00000125u, 0x0003003eu, 0x00000121u, 0x00000126u, 0x0004003du,
    0x0000000au, 0x00000127u, 0x00000121u, 0x000500b8u, 0x00000011u, 0x00000128u, 0x00000127u, 0x00000069u,
    0x000400a8u, 0x00000011u, 0x00000129u, 0x00000128u, 0x000300f7u, 0x0000012bu, 0x00000000u, 0x000400fau,
    0x00000129u, 0x0000012au, 0x0000012bu, 0x000200f8u, 0x0000012au, 0x0004003du, 0x0000000au, 0x0000012cu,
    0x0000010eu, 0x0004003du, 0x0000000au, 0x0000012du, 0x00000121u, 0x00050081u, 0x0000000au, 0x0000012eu,
    0x0000012cu, 0x0000012du, 0x000500bau, 0x00000011u, 0x0000012fu, 0x0000012eu, 0x000000a1u, 0x000200f9u,
    0x0000012bu, 0x000200f8u, 0x0000012bu, 0x000700f5u, 0x00000011u, 0x00000130u, 0x00000128u, 0x0000011au,
    0x0000012fu, 0x0000012au, 0x000300f7u, 0x00000132u, 0x00000000u, 0x000400fau, 0x00000130u, 0x00000131u,
    0x00000132u, 0x000200f8u, 0x00000131u, 0x000200f9u, 0x000000d1u, 0x000200f8u, 0x00000132u, 0x00050041u,
    0x0000000fu, 0x00000135u, 0x000000deu, 0x000000f1u, 0x0004003du, 0x0000000eu, 0x00000136u, 0x00000135u,
    0x0004003du, 0x0000000eu, 0x00000137u, 0x0000011cu, 0x00050094u, 0x0000000au, 0x00000138u, 0x00000136u,
    0x00000137u, 0x0004003du, 0x0000000au, 0x00000139u, 0x00000106u, 0x00050085u, 0x0000000au, 0x0000013au,
    0x00000138u, 0x00000139u, 0x0003003eu, 0x00000134u, 0x0000013au, 0x0004003du, 0x0000000au, 0x0000013bu,
    0x00000134u, 0x000500bau, 0x00000011u, 0x0000013du, 0x0000013bu, 0x0000013cu, 0x0004003du, 0x0000000au,
    0x0000013eu, 0x00000134u, 0x0004003du, 0x0000000au, 0x0000013fu, 0x000000a5u, 0x000500b8u, 0x00000011u,
    0x00000140u, 0x0000013eu, 0x0000013fu, 0x000500a7u, 0x00000011u, 0x00000141u, 0x0000013du, 0x00000140u,
    0x000300f7u, 0x00000143u, 0x00000000u, 0x000400fau, 0x00000141u, 0x00000142u, 0x00000143u, 0x000200f8u,
    0x00000142u, 0x0004003du, 0x0000000au, 0x00000144u, 0x00000134u, 0x0003003eu, 0x000000a5u, 0x00000144u,
    0x0004003du, 0x00000006u, 0x00000145u, 0x000000d7u, 0x0003003eu, 0x0000001fu, 0x00000145u, 0x000200f9u,
    0x00000143u, 0x000200f8u, 0x00000143u, 0x000200f9u, 0x000000d1u, 0x000200f8u, 0x000000d1u, 0x0004003du,
    0x00000006u, 0x00000146u, 0x000000cdu, 0x00050080u, 0x00000006u, 0x00000147u, 0x00000146u, 0x000000c0u,
    0x0003003eu, 0x000000cdu, 0x00000147u, 0x000200f9u, 0x000000ceu, 0x000200f8u, 0x000000d0u, 0x0004003du,
    0x000000a8u, 0x00000148u, 0x000000aau, 0x000500aau, 0x00000011u, 0x00000149u, 0x00000148u, 0x000000abu,
    0x000300f7u, 0x0000014bu, 0x00000000u, 0x000400fau, 0x00000149u, 0x0000014au, 0x0000014bu, 0x000200f8u,
    0x0000014au, 0x000200f9u, 0x000000afu, 0x000200f8u, 0x0000014bu, 0x0004003du, 0x000000a8u, 0x00000151u,
    0x000000aau, 0x00050082u, 0x000000a8u, 0x00000152u, 0x00000151u, 0x000000c0u, 0x0003003eu, 0x000000aau,
    0x00000152u, 0x00050041u, 0x0000001bu, 0x00000153u, 0x00000150u, 0x00000152u, 0x0004003du, 0x00000006u,
    0x00000154u, 0x00000153u, 0x0003003eu, 0x000000acu, 0x00000154u, 0x000200f9u, 0x000000b0u, 0x000200f8u,
    0x000000ccu, 0x00050041u, 0x0000001bu, 0x00000157u, 0x000000b3u, 0x000000c0u, 0x0004003du, 0x00000006u,
    0x00000158u, 0x00000157u, 0x0003003eu, 0x00000156u, 0x00000158u, 0x0004003du, 0x00000006u, 0x0000015au,
    0x00000156u, 0x00050080u, 0x00000006u, 0x0000015bu, 0x0000015au, 0x00000062u, 0x0003003eu, 0x00000159u,
    0x0000015bu, 0x0004003du, 0x00000006u, 0x0000015eu, 0x00000156u, 0x0004003du, 0x00000006u, 0x0000015fu,
    0x00000156u, 0x0004003du, 0x0000000eu, 0x00000162u, 0x0000001du, 0x0003003eu, 0x00000161u, 0x00000162u,
    0x0004003du, 0x0000000eu, 0x00000164u, 0x000000a0u, 0x0003003eu, 0x00000163u, 0x00000164u, 0x00070041u,
    0x00000166u, 0x00000167u, 0x000000b8u, 0x000000abu, 0x0000015eu, 0x000000abu, 0x0004003du, 0x0000000eu,
    0x00000168u, 0x00000167u, 0x0003003eu, 0x00000165u, 0x00000168u, 0x00070041u, 0x00000166u, 0x0000016au,
    0x000000b8u, 0x000000abu, 0x0000015fu, 0x000000c3u, 0x0004003du, 0x0000000eu, 0x0000016bu, 0x0000016au,
    0x0003003eu, 0x00000169u, 0x0000016bu, 0x0004003du, 0x0000000au, 0x0000016du, 0x000000a5u, 0x0003003eu,
    0x0000016cu, 0x0000016du, 0x000a0039u, 0x00000011u, 0x0000016fu, 0x00000019u, 0x00000161u, 0x00000163u,
    0x00000165u, 0x00000169u, 0x0000016cu, 0x0000016eu, 0x0004003du, 0x0000000au, 0x00000170u, 0x0000016eu,
    0x0003003eu, 0x00000160u, 0x00000170u, 0x0003003eu, 0x0000015du, 0x0000016fu, 0x0004003du, 0x00000006u,
    0x00000172u, 0x00000159u, 0x0004003du, 0x00000006u, 0x00000173u, 0x00000159u, 0x0004003du, 0x0000000eu,
    0x00000176u, 0x0000001du, 0x0003003eu, 0x00000175u, 0x00000176u, 0x0004003du, 0x0000000eu, 0x00000178u,
    0x000000a0u, 0x0003003eu, 0x00000177u, 0x00000178u, 0x00070041u, 0x00000166u, 0x0000017au, 0x000000b8u,
    0x000000abu, 0x00000172u, 0x000000abu, 0x0004003du, 0x0000000eu, 0x0000017bu, 0x0000017au, 0x0003003eu,
    0x00000179u, 0x0000017bu, 0x00070041u, 0x00000166u, 0x0000017du, 0x000000b8u, 0x000000abu, 0x00000173u,
    0x000000c3u, 0x0004003du, 0x0000000eu, 0x0000017eu, 0x0000017du, 0x0003003eu, 0x0000017cu, 0x0000017eu,
    0x0004003du, 0x0000000au, 0x00000180u, 0x000000a5u, 0x0003003eu, 0x0000017fu, 0x00000180u, 0x000a0039u,
    0x00000011u, 0x00000182u, 0x00000019u, 0x00000175u, 0x00000177u, 0x00000179u, 0x0000017cu, 0x0000017fu,
    0x00000181u, 0x0004003du, 0x0000000au, 0x00000183u, 0x00000181u, 0x0003003eu, 0x00000174u, 0x00000183u,
    0x0003003eu, 0x00000171u, 0x00000182u, 0x0004003du, 0x00000011u, 0x00000184u, 0x0000015du, 0x0004003du,
    0x00000011u, 0x00000185u, 0x00000171u, 0x000500a7u, 0x00000011u, 0x00000186u, 0x00000184u, 0x00000185u,
    0x000300f7u, 0x00000188u, 0x00000000u, 0x000400fau, 0x00000186u, 0x00000187u, 0x0000019cu, 0x000200f8u,
    0x00000187u, 0x0004003du, 0x0000000au, 0x00000189u, 0x00000174u, 0x0004003du, 0x0000000au, 0x0000018au,
    0x00000160u, 0x000500b8u, 0x00000011u, 0x0000018bu, 0x00000189u, 0x0000018au, 0x000300f7u, 0x0000018du,
    0x00000000u, 0x000400fau, 0x0000018bu, 0x0000018cu, 0x0000018du, 0x000200f8u, 0x0000018cu, 0x0004003du,
    0x00000006u, 0x0000018fu, 0x00000156u, 0x0003003eu, 0x0000018eu, 0x0000018fu, 0x0004003du, 0x00000006u,
    0x00000190u, 0x00000159u, 0x0003003eu, 0x00000156u, 0x00000190u, 0x0004003du, 0x00000006u, 0x00000191u,
    0x0000018eu, 0x0003003eu, 0x00000159u, 0x00000191u, 0x000200f9u, 0x0000018du, 0x000200f8u, 0x0000018du,
    0x0004003du, 0x00000006u, 0x00000192u, 0x00000156u, 0x0003003eu, 0x000000acu, 0x00000192u, 0x0004003du,
    0x000000a8u, 0x00000193u, 0x000000aau, 0x000500b1u, 0x00000011u, 0x00000195u, 0x00000193u, 0x00000194u,
    0x000300f7u, 0x00000197u, 0x00000000u, 0x000400fau, 0x00000195u, 0x00000196u, 0x00000197u, 0x000200f8u,
    0x00000196u, 0x0004003du, 0x000000a8u, 0x00000198u, 0x000000aau, 0x00050080u, 0x000000a8u, 0x00000199u,
    0x00000198u, 0x000000c0u, 0x0003003eu, 0x000000aau, 0x00000199u, 0x0004003du, 0x00000006u, 0x0000019au,
    0x00000159u, 0x00050041u, 0x0000001bu, 0x0000019bu, 0x00000150u, 0x00000198u, 0x0003003eu, 0x0000019bu,
    0x0000019au, 0x000200f9u, 0x00000197u, 0x000200f8u, 0x00000197u, 0x000200f9u, 0x00000188u, 0x000200f8u,
    0x0000019cu, 0x0004003du, 0x00000011u, 0x0000019du, 0x0000015du, 0x000300f7u, 0x0000019fu, 0x00000000u,
    0x000400fau, 0x0000019du, 0x0000019eu, 0x000001a1u, 0x000200f8u, 0x0000019eu, 0x0004003du, 0x00000006u,
    0x000001a0u, 0x00000156u, 0x0003003eu, 0x000000acu, 0x000001a0u, 0x000200f9u, 0x0000019fu, 0x000200f8u,
    0x000001a1u, 0x0004003du, 0x00000011u, 0x000001a2u, 0x00000171u, 0x000300f7u, 0x000001a4u, 0x00000000u,
    0x000400fau, 0x000001a2u, 0x000001a3u, 0x000001a6u, 0x000200f8u, 0x000001a3u, 0x0004003du, 0x00000006u,
    0x000001a5u, 0x00000159u, 0x0003003eu, 0x000000acu, 0x000001a5u, 0x000200f9u, 0x000001a4u, 0x000200f8u,
    0x000001a6u, 0x0004003du, 0x000000a8u, 0x000001a7u, 0x000000aau, 0x000500aau, 0x00000011u, 0x000001a8u,
    0x000001a7u, 0x000000abu, 0x000300f7u, 0x000001aau, 0x00000000u, 0x000400fau, 0x000001a8u, 0x000001a9u,
    0x000001aau, 0x000200f8u, 0x000001a9u, 0x000200f9u, 0x000000afu, 0x000200f8u, 0x000001aau, 0x0004003du,
    0x000000a8u, 0x000001acu, 0x000000aau, 0x00050082u, 0x000000a8u, 0x000001adu, 0x000001acu, 0x000000c0u,
    0x0003003eu, 0x000000aau, 0x000001adu, 0x00050041u, 0x0000001bu, 0x000001aeu, 0x00000150u, 0x000001adu,
    0x0004003du, 0x00000006u, 0x000001afu, 0x000001aeu, 0x0003003eu, 0x000000acu, 0x000001afu, 0x000200f9u,
    0x000001a4u, 0x000200f8u, 0x000001a4u, 0x000200f9u, 0x0000019fu, 0x000200f8u, 0x0000019fu, 0x000200f9u,
    0x00000188u, 0x000200f8u, 0x00000188u, 0x000200f9u, 0x000000b0u, 0x000200f8u, 0x000000b0u, 0x000200f9u,
    0x000000adu, 0x000200f8u, 0x000000afu, 0x0004003du, 0x0000000au, 0x000001b0u, 0x000000a5u, 0x000200feu,
    0x000001b0u, 0x00010038u, 0x00050036u, 0x0000000eu, 0x00000024u, 0x00000000u, 0x00000022u, 0x00030037u,
    0x0000000fu, 0x00000023u, 0x000200f8u, 0x00000025u, 0x0004003bu, 0x0000000fu, 0x000001b3u, 0x00000007u,
    0x0004003bu, 0x00000010u, 0x000001b8u, 0x00000007u, 0x0004003bu, 0x0000000fu, 0x000001bfu, 0x00000007u,
    0x0004003bu, 0x00000010u, 0x000001cbu, 0x00000007u, 0x0003003eu, 0x000001b3u, 0x000001b7u, 0x00050041u,
    0x00000010u, 0x000001b9u, 0x00000023u, 0x00000062u, 0x0004003du, 0x0000000au, 0x000001bau, 0x000001b9u,
    0x00050085u, 0x0000000au, 0x000001bcu, 0x000001bau, 0x000001bbu, 0x00050081u, 0x0000000au, 0x000001bdu,
    0x000001bcu, 0x000001bbu, 0x0008000cu, 0x0000000au, 0x000001beu, 0x00000001u, 0x0000002bu, 0x000001bdu,
    0x00000069u, 0x000000a1u, 0x0003003eu, 0x000001b8u, 0x000001beu, 0x0004003du, 0x0000000au, 0x000001c8u,
    0x000001b8u, 0x00060050u, 0x0000000eu, 0x000001c9u, 0x000001c8u, 0x000001c8u, 0x000001c8u, 0x0008000cu,
    0x0000000eu, 0x000001cau, 0x00000001u, 0x0000002eu, 0x000001c3u, 0x000001c7u, 0x000001c9u, 0x0003003eu,
    0x000001bfu, 0x000001cau, 0x0004003du, 0x0000000eu, 0x000001ccu, 0x00000023u, 0x0004003du, 0x0000000eu,
    0x000001cdu, 0x000001b3u, 0x00050094u, 0x0000000au, 0x000001ceu, 0x000001ccu, 0x000001cdu, 0x0007000cu,
    0x0000000au, 0x000001cfu, 0x00000001u, 0x00000028u, 0x000001ceu, 0x00000069u, 0x0007000cu, 0x0000000au,
    0x000001d1u, 0x00000001u, 0x0000001au, 0x000001cfu, 0x000001d0u, 0x0003003eu, 0x000001cbu, 0x000001d1u,
    0x0004003du, 0x0000000eu, 0x000001d2u, 0x000001bfu, 0x0004003du, 0x0000000au, 0x000001d7u, 0x000001cbu,
    0x0005008eu, 0x0000000eu, 0x000001d8u, 0x000001d6u, 0x000001d7u, 0x00050081u, 0x0000000eu, 0x000001d9u,
    0x000001d2u, 0x000001d8u, 0x000200feu, 0x000001d9u, 0x00010038u, 0x00050036u, 0x0000000eu, 0x00000027u,
    0x00000000u, 0x00000022u, 0x00030037u, 0x0000000fu, 0x00000026u, 0x000200f8u, 0x00000028u, 0x0004003bu,
    0x00000010u, 0x000001dcu, 0x00000007u, 0x0004003bu, 0x00000010u, 0x000001deu, 0x00000007u, 0x0004003bu,
    0x00000010u, 0x000001e0u, 0x00000007u, 0x0004003bu, 0x00000010u, 0x000001e4u, 0x00000007u, 0x0004003bu,
    0x0000000fu, 0x000001e7u, 0x00000007u, 0x0004003bu, 0x0000000fu, 0x000001f2u, 0x00000007u, 0x0004003bu,
    0x0000000fu, 0x000001f7u, 0x00000007u, 0x00040039u, 0x0000000au, 0x000001ddu, 0x0000000cu, 0x0003003eu,
    0x000001dcu, 0x000001ddu, 0x00040039u, 0x0000000au, 0x000001dfu, 0x0000000cu, 0x0003003eu, 0x000001deu,
    0x000001dfu, 0x0004003du, 0x0000000au, 0x000001e2u, 0x000001dcu, 0x00050085u, 0x0000000au, 0x000001e3u,
    0x000001e1u, 0x000001e2u, 0x0003003eu, 0x000001e0u, 0x000001e3u, 0x0004003du, 0x0000000au, 0x000001e5u,
    0x000001deu, 0x0006000cu, 0x0000000au, 0x000001e6u, 0x00000001u, 0x0000001fu, 0x000001e5u, 0x0003003eu,
    0x000001e4u, 0x000001e6u, 0x00050041u, 0x00000010u, 0x000001e8u, 0x00000026u, 0x00000062u, 0x0004003du,
    0x0000000au, 0x000001e9u, 0x000001e8u, 0x0006000cu, 0x0000000au, 0x000001eau, 0x00000001u, 0x00000004u,
    0x000001e9u, 0x000500b8u, 0x00000011u, 0x000001ecu, 0x000001eau, 0x000001ebu, 0x00060050u, 0x000001efu,
    0x000001f0u, 0x000001ecu, 0x000001ecu, 0x000001ecu, 0x000600a9u, 0x0000000eu, 0x000001f1u, 0x000001f0u,
    0x000001edu, 0x000001eeu, 0x0003003eu, 0x000001e7u, 0x000001f1u, 0x0004003du, 0x0000000eu, 0x000001f3u,
    0x000001e7u, 0x0004003du, 0x0000000eu, 0x000001f4u, 0x00000026u, 0x0007000cu, 0x0000000eu, 0x000001f5u,
    0x00000001u, 0x00000044u, 0x000001f3u, 0x000001f4u, 0x0006000cu, 0x0000000eu, 0x000001f6u, 0x00000001u,
    0x00000045u, 0x000001f5u, 0x0003003eu, 0x000001f2u, 0x000001f6u, 0x0004003du, 0x0000000eu, 0x000001f8u,
    0x00000026u, 0x0004003du, 0x0000000eu, 0x000001f9u, 0x000001f2u, 0x0007000cu, 0x0000000eu, 0x000001fau,
    0x00000001u, 0x00000044u, 0x000001f8u, 0x000001f9u, 0x0003003eu, 0x000001f7u, 0x000001fau, 0x0004003du,
    0x0000000eu, 0x000001fbu, 0x000001f2u, 0x0004003du, 0x0000000au, 0x000001fcu, 0x000001e0u, 0x0006000cu,
    0x0000000au, 0x000001fdu, 0x00000001u, 0x0000000eu, 0x000001fcu, 0x0004003du, 0x0000000au, 0x000001feu,
    0x000001e4u, 0x00050085u, 0x0000000au, 0x000001ffu, 0x000001fdu, 0x000001feu, 0x0005008eu, 0x0000000eu,
    0x00000200u, 0x000001fbu, 0x000001ffu, 0x0004003du, 0x0000000eu, 0x00000201u, 0x000001f7u, 0x0004003du,
    0x0000000au, 0x00000202u, 0x000001e0u, 0x0006000cu, 0x0000000au, 0x00000203u, 0x00000001u, 0x0000000du,
    0x00000202u, 0x0004003du, 0x0000000au, 0x00000204u, 0x000001e4u, 0x00050085u, 0x0000000au, 0x00000205u,
    0x00000203u, 0x00000204u, 0x0005008eu, 0x0000000eu, 0x00000206u, 0x00000201u, 0x00000205u, 0x00050081u,
    0x0000000eu, 0x00000207u, 0x00000200u, 0x00000206u, 0x0004003du, 0x0000000eu, 0x00000208u, 0x00000026u,
    0x0004003du, 0x0000000au, 0x00000209u, 0x000001deu, 0x00050083u, 0x0000000au, 0x0000020au, 0x000000a1u,
    0x00000209u, 0x0007000cu, 0x0000000au, 0x0000020bu, 0x00000001u, 0x00000028u, 0x00000069u, 0x0000020au,
    0x0006000cu, 0x0000000au, 0x0000020cu, 0x00000001u, 0x0000001fu, 0x0000020bu, 0x0005008eu, 0x0000000eu,
    0x0000020du, 0x00000208u, 0x0000020cu, 0x00050081u, 0x0000000eu, 0x0000020eu, 0x00000207u, 0x0000020du,
    0x0006000cu, 0x0000000eu, 0x0000020fu, 0x00000001u, 0x00000045u, 0x0000020eu, 0x000200feu, 0x0000020fu,
    0x00010038u,
};
/* END GENERATED SPIR-V */

/* ------------------------------------------------------------------ small helpers */
static void json_escape(const char *s, char *out, size_t cap) {
  size_t o = 0;
  for (; *s && o + 7 < cap; s++) {
    unsigned char c = (unsigned char)*s;
    if (c == '"' || c == '\\') { out[o++] = '\\'; out[o++] = (char)c; }
    else if (c < 0x20) o += (size_t)snprintf(out + o, cap - o, "\\u%04x", c);
    else out[o++] = (char)c;
  }
  out[o] = 0;
}

static const char *type_name(int32_t t) {
  switch (t) {
    case RM_DEVICE_TYPE_INTEGRATED_GPU: return "integrated";
    case RM_DEVICE_TYPE_DISCRETE_GPU: return "discrete";
    case RM_DEVICE_TYPE_VIRTUAL_GPU: return "virtual";
    case RM_DEVICE_TYPE_CPU: return "cpu";
    default: return "other";
  }
}

static int fail(const char *reason) {
  printf("{\"ok\":false,\"reason\":\"%s\"}\n", reason);
  fflush(stdout);
  return 2;
}

static double now_s(void) {
  struct timespec ts;
  clock_gettime(CLOCK_MONOTONIC, &ts);
  return (double)ts.tv_sec + (double)ts.tv_nsec * 1e-9;
}

static int publish(int fd, uint64_t v) {
  unsigned char b[8];
  for (int i = 0; i < 8; i++) b[i] = (unsigned char)(v >> (8 * i));
  return pwrite(fd, b, 8, 0) == 8 ? 0 : -1;
}

/* ------------------------------------------------------------------ scene + BVH */
typedef struct { float v0[3]; uint32_t mat; float e1[3]; uint32_t pad0; float e2[3]; uint32_t pad1; } Tri;
typedef struct { float bmin[3]; uint32_t leftFirst; float bmax[3]; uint32_t count; } Node;
typedef struct { float albedo[4]; float emission[4]; } Mat;

typedef struct { Tri *t; uint32_t n, cap; } TriList;

static uint32_t lcg_state = 12345u;
static float frand(void) {
  lcg_state = lcg_state * 1664525u + 1013904223u;
  return (float)(lcg_state >> 8) * (1.0f / 16777216.0f);
}

static void add_tri(TriList *l, const float a[3], const float b[3], const float c[3], uint32_t mat) {
  if (l->n == l->cap) {
    l->cap = l->cap ? l->cap * 2 : 1024;
    l->t = realloc(l->t, sizeof(Tri) * l->cap);
    if (!l->t) exit(3);
  }
  Tri *t = &l->t[l->n++];
  memset(t, 0, sizeof *t);
  for (int i = 0; i < 3; i++) { t->v0[i] = a[i]; t->e1[i] = b[i] - a[i]; t->e2[i] = c[i] - a[i]; }
  t->mat = mat;
}

static void add_quad(TriList *l, const float a[3], const float b[3], const float c[3], const float d[3], uint32_t mat) {
  add_tri(l, a, b, c, mat);
  add_tri(l, a, c, d, mat);
}

static void add_box(TriList *l, float x0, float y0, float z0, float x1, float y1, float z1, uint32_t mat) {
  float p[8][3] = {{x0, y0, z0}, {x1, y0, z0}, {x1, y1, z0}, {x0, y1, z0},
                   {x0, y0, z1}, {x1, y0, z1}, {x1, y1, z1}, {x0, y1, z1}};
  add_quad(l, p[0], p[1], p[2], p[3], mat);
  add_quad(l, p[5], p[4], p[7], p[6], mat);
  add_quad(l, p[4], p[0], p[3], p[7], mat);
  add_quad(l, p[1], p[5], p[6], p[2], mat);
  add_quad(l, p[3], p[2], p[6], p[7], mat);
  add_quad(l, p[4], p[5], p[1], p[0], mat);
}

static void norm3(float v[3]) {
  float l = sqrtf(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]);
  v[0] /= l; v[1] /= l; v[2] /= l;
}

static void sphere_tri(TriList *l, const float a[3], const float b[3], const float c[3], int depth,
                       const float ctr[3], float r, uint32_t mat) {
  if (depth == 0) {
    float pa[3], pb[3], pc[3];
    for (int i = 0; i < 3; i++) { pa[i] = ctr[i] + a[i] * r; pb[i] = ctr[i] + b[i] * r; pc[i] = ctr[i] + c[i] * r; }
    add_tri(l, pa, pb, pc, mat);
    return;
  }
  float ab[3], bc[3], ca[3];
  for (int i = 0; i < 3; i++) { ab[i] = a[i] + b[i]; bc[i] = b[i] + c[i]; ca[i] = c[i] + a[i]; }
  norm3(ab); norm3(bc); norm3(ca);
  sphere_tri(l, a, ab, ca, depth - 1, ctr, r, mat);
  sphere_tri(l, b, bc, ab, depth - 1, ctr, r, mat);
  sphere_tri(l, c, ca, bc, depth - 1, ctr, r, mat);
  sphere_tri(l, ab, bc, ca, depth - 1, ctr, r, mat);
}

static void add_sphere(TriList *l, float cx, float cy, float cz, float r, int depth, uint32_t mat) {
  static const float V[6][3] = {{1, 0, 0}, {-1, 0, 0}, {0, 1, 0}, {0, -1, 0}, {0, 0, 1}, {0, 0, -1}};
  static const int F[8][3] = {{0, 2, 4}, {4, 2, 1}, {1, 2, 5}, {5, 2, 0}, {4, 3, 0}, {1, 3, 4}, {5, 3, 1}, {0, 3, 5}};
  const float ctr[3] = {cx, cy, cz};
  for (int f = 0; f < 8; f++) sphere_tri(l, V[F[f][0]], V[F[f][1]], V[F[f][2]], depth, ctr, r, mat);
}

#define NUM_MATS 8
static void build_scene(TriList *l, Mat mats[NUM_MATS]) {
  static const float alb[NUM_MATS][3] = {{0.75f, 0.75f, 0.72f}, {0.80f, 0.25f, 0.20f}, {0.25f, 0.55f, 0.80f},
                                         {0.85f, 0.75f, 0.30f}, {0.35f, 0.70f, 0.40f}, {0.60f, 0.40f, 0.75f},
                                         {0.90f, 0.90f, 0.90f}, {0.20f, 0.20f, 0.22f}};
  memset(mats, 0, sizeof(Mat) * NUM_MATS);
  for (int i = 0; i < NUM_MATS; i++) {
    for (int c = 0; c < 3; c++) mats[i].albedo[c] = alb[i][c];
    mats[i].albedo[3] = 1.0f;
  }
  mats[6].emission[0] = 8.0f; mats[6].emission[1] = 7.0f; mats[6].emission[2] = 5.5f; /* light panels */
  lcg_state = 12345u;
  const float g0[3] = {-120, 0, -120}, g1[3] = {120, 0, -120}, g2[3] = {120, 0, 120}, g3[3] = {-120, 0, 120};
  add_quad(l, g0, g3, g2, g1, 0);
  for (int ix = 0; ix < 24; ix++) {           /* a small city: 576 boxes */
    for (int iz = 0; iz < 24; iz++) {
      float x = -48.0f + (float)ix * 4.0f + frand() * 0.8f;
      float z = -8.0f + (float)iz * 4.0f + frand() * 0.8f;
      float w = 1.2f + frand() * 1.4f, d = 1.2f + frand() * 1.4f, h = 0.5f + frand() * frand() * 14.0f;
      uint32_t m = (frand() < 0.04f) ? 6u : 1u + (uint32_t)(frand() * 5.0f) % 5u;
      add_box(l, x, 0.0f, z, x + w, h, z + d, m);
    }
  }
  for (int s = 0; s < 16; s++) {               /* 16 spheres, 2048 triangles each */
    float a = (float)s * 0.3927f;
    float r = 1.4f + (float)(s % 4) * 0.6f;
    add_sphere(l, cosf(a) * 14.0f, r + 0.2f, -16.0f + sinf(a) * 6.0f, r, 4, (uint32_t)(s % 6));
  }
}

typedef struct { float lo[3], hi[3]; } Box;

static void box_empty(Box *b) {
  for (int i = 0; i < 3; i++) { b->lo[i] = 1e30f; b->hi[i] = -1e30f; }
}
static void box_add(Box *b, const float p[3]) {
  for (int i = 0; i < 3; i++) { if (p[i] < b->lo[i]) b->lo[i] = p[i]; if (p[i] > b->hi[i]) b->hi[i] = p[i]; }
}
static void box_merge(Box *b, const Box *o) { box_add(b, o->lo); box_add(b, o->hi); }
static float box_area(const Box *b) {
  float d[3];
  for (int i = 0; i < 3; i++) { d[i] = b->hi[i] - b->lo[i]; if (d[i] < 0) return 0.0f; }
  return d[0] * d[1] + d[1] * d[2] + d[2] * d[0];
}

typedef struct {
  const Tri *tris; uint32_t *idx; float (*cen)[3]; Box *tbox;
  Node *nodes; uint32_t used, cap; uint32_t max_depth;
} Bvh;

#define BINS 12
#define LEAF_MAX 4

static void bvh_bounds(Bvh *b, uint32_t first, uint32_t count, Box *out, Box *cent) {
  box_empty(out);
  box_empty(cent);
  for (uint32_t i = first; i < first + count; i++) {
    box_merge(out, &b->tbox[b->idx[i]]);
    box_add(cent, b->cen[b->idx[i]]);
  }
}

static void bvh_subdivide(Bvh *b, uint32_t ni, uint32_t first, uint32_t count, uint32_t depth) {
  Box bounds, cb;
  bvh_bounds(b, first, count, &bounds, &cb);
  Node *n = &b->nodes[ni];
  for (int i = 0; i < 3; i++) { n->bmin[i] = bounds.lo[i]; n->bmax[i] = bounds.hi[i]; }
  if (depth > b->max_depth) b->max_depth = depth;
  int axis = -1;
  float split = 0.0f;
  if (count > LEAF_MAX && depth < 40) {
    float best = box_area(&bounds) * (float)count; /* cost of a leaf */
    for (int a = 0; a < 3; a++) {
      float lo = cb.lo[a], hi = cb.hi[a];
      if (hi - lo < 1e-6f) continue;
      Box bin[BINS];
      uint32_t cnt[BINS] = {0};
      for (int k = 0; k < BINS; k++) box_empty(&bin[k]);
      float scale = (float)BINS / (hi - lo);
      for (uint32_t i = first; i < first + count; i++) {
        uint32_t t = b->idx[i];
        int k = (int)((b->cen[t][a] - lo) * scale);
        if (k >= BINS) k = BINS - 1;
        if (k < 0) k = 0;
        cnt[k]++;
        box_merge(&bin[k], &b->tbox[t]);
      }
      float la[BINS], ra[BINS];
      uint32_t lc[BINS], rc[BINS];
      Box acc;
      uint32_t sum = 0;
      box_empty(&acc);
      for (int k = 0; k < BINS - 1; k++) {
        sum += cnt[k]; lc[k] = sum;
        if (cnt[k]) box_merge(&acc, &bin[k]);
        la[k] = box_area(&acc);
      }
      box_empty(&acc);
      sum = 0;
      for (int k = BINS - 1; k > 0; k--) {
        sum += cnt[k]; rc[k - 1] = sum;
        if (cnt[k]) box_merge(&acc, &bin[k]);
        ra[k - 1] = box_area(&acc);
      }
      for (int k = 0; k < BINS - 1; k++) {
        if (!lc[k] || !rc[k]) continue;
        float cost = la[k] * (float)lc[k] + ra[k] * (float)rc[k];
        if (cost < best) { best = cost; axis = a; split = lo + (float)(k + 1) / scale; }
      }
    }
  }
  if (axis < 0) { n->leftFirst = first; n->count = count; return; }
  uint32_t i = first, j = first + count;
  while (i < j) {
    if (b->cen[b->idx[i]][axis] < split) i++;
    else { uint32_t t = b->idx[i]; b->idx[i] = b->idx[--j]; b->idx[j] = t; }
  }
  uint32_t left = i - first;
  if (left == 0 || left == count) { n->leftFirst = first; n->count = count; return; }
  uint32_t li = b->used;
  b->used += 2;
  n->leftFirst = li;
  n->count = 0;
  bvh_subdivide(b, li, first, left, depth + 1);
  bvh_subdivide(b, li + 1, i, count - left, depth + 1);
}

/* Builds the BVH and reorders the triangles to match the leaves. */
static Node *build_bvh(Tri *tris, uint32_t n, uint32_t *node_count, uint32_t *depth) {
  Bvh b;
  memset(&b, 0, sizeof b);
  b.tris = tris;
  b.idx = malloc(sizeof(uint32_t) * n);
  b.cen = malloc(sizeof(float[3]) * n);
  b.tbox = malloc(sizeof(Box) * n);
  b.cap = 2 * n + 1;
  b.nodes = calloc(b.cap, sizeof(Node));
  if (!b.idx || !b.cen || !b.tbox || !b.nodes) exit(3);
  for (uint32_t i = 0; i < n; i++) {
    const Tri *t = &tris[i];
    float p1[3], p2[3];
    for (int k = 0; k < 3; k++) { p1[k] = t->v0[k] + t->e1[k]; p2[k] = t->v0[k] + t->e2[k]; }
    b.idx[i] = i;
    box_empty(&b.tbox[i]);
    box_add(&b.tbox[i], t->v0); box_add(&b.tbox[i], p1); box_add(&b.tbox[i], p2);
    for (int k = 0; k < 3; k++) b.cen[i][k] = (t->v0[k] + p1[k] + p2[k]) * (1.0f / 3.0f);
  }
  b.used = 1;
  bvh_subdivide(&b, 0, 0, n, 0);
  Tri *sorted = malloc(sizeof(Tri) * n);
  if (!sorted) exit(3);
  for (uint32_t i = 0; i < n; i++) sorted[i] = tris[b.idx[i]];
  memcpy(tris, sorted, sizeof(Tri) * n);
  free(sorted); free(b.idx); free(b.cen); free(b.tbox);
  *node_count = b.used;
  *depth = b.max_depth;
  return b.nodes;
}

/* ------------------------------------------------------------------ Vulkan setup */
typedef struct { RmHandle buf, mem; uint64_t size; void *map; } Buf;

typedef struct {
  void *lib;
  RmDisp inst, phys, dev, queue;
  RmPhysicalDeviceProperties props;
  RmPhysicalDeviceMemoryProperties memp;
  uint32_t qfam;
} Gpu;

static void *open_loader(void) {
  static const char *names[] = {"libvulkan.so.1", "libvulkan.so", "libvulkan.1.dylib", "libMoltenVK.dylib"};
  for (size_t i = 0; i < sizeof names / sizeof names[0]; i++) {
    void *h = dlopen(names[i], RTLD_NOW | RTLD_LOCAL);
    if (h) return h;
  }
  return NULL;
}

static int rank(int32_t type) {
  switch (type) {
    case RM_DEVICE_TYPE_DISCRETE_GPU: return 4;
    case RM_DEVICE_TYPE_INTEGRATED_GPU: return 3;
    case RM_DEVICE_TYPE_VIRTUAL_GPU: return 2;
    case RM_DEVICE_TYPE_OTHER: return 1;
    default: return 0; /* CPU */
  }
}

/* Opens the loader and the instance and picks a device: discrete first, then integrated.
 * Returns NULL or a reason. On success g->phys and g->props are set. */
static const char *gpu_pick(Gpu *g, int allow_cpu, char *list, size_t list_cap) {
  memset(g, 0, sizeof *g);
  g->lib = open_loader();
  if (!g->lib) return "no_vulkan_loader";
  void *sym = dlsym(g->lib, "vkGetInstanceProcAddr");
  memcpy(&vk.GetInstanceProcAddr, &sym, sizeof sym);
  if (!vk.GetInstanceProcAddr) return "no_vulkan_loader";
  LOAD_I(NULL, CreateInstance);
  if (!vk.CreateInstance) return "no_vulkan_loader";
  RmApplicationInfo app = {RM_ST_APPLICATION_INFO, NULL, "rog-monitor-pathtrace", 1, "rog-monitor", 1, RM_API_1_0};
  RmInstanceCreateInfo ici = {RM_ST_INSTANCE_CREATE_INFO, NULL, 0, &app, 0, NULL, 0, NULL};
  if (vk.CreateInstance(&ici, NULL, &g->inst) != RM_SUCCESS) return "no_vulkan_instance";
  LOAD_I(g->inst, DestroyInstance);
  LOAD_I(g->inst, EnumeratePhysicalDevices);
  LOAD_I(g->inst, GetPhysicalDeviceProperties);
  LOAD_I(g->inst, GetPhysicalDeviceQueueFamilyProperties);
  LOAD_I(g->inst, GetPhysicalDeviceMemoryProperties);
  LOAD_I(g->inst, CreateDevice);
  LOAD_I(g->inst, GetDeviceProcAddr);
  uint32_t n = 0;
  if (vk.EnumeratePhysicalDevices(g->inst, &n, NULL) != RM_SUCCESS || n == 0) return "no_vulkan_device";
  if (n > 16) n = 16;
  RmDisp devs[16];
  if (vk.EnumeratePhysicalDevices(g->inst, &n, devs) < 0) return "no_vulkan_device";
  int best = -1, best_rank = -1;
  size_t lo = 0;
  if (list_cap) list[0] = 0;
  for (uint32_t i = 0; i < n; i++) {
    RmPhysicalDeviceProperties p;
    vk.GetPhysicalDeviceProperties(devs[i], &p);
    uint32_t qn = 0;
    vk.GetPhysicalDeviceQueueFamilyProperties(devs[i], &qn, NULL);
    RmQueueFamilyProperties q[32];
    if (qn > 32) qn = 32;
    vk.GetPhysicalDeviceQueueFamilyProperties(devs[i], &qn, q);
    int has_compute = 0;
    for (uint32_t k = 0; k < qn; k++) if (q[k].queueFlags & RM_QUEUE_COMPUTE_BIT) { has_compute = 1; break; }
    if (list_cap) {
      char name[600];
      json_escape(p.deviceName, name, sizeof name);
      int w = snprintf(list + lo, list_cap - lo, "%s{\"name\":\"%s\",\"type\":\"%s\",\"vendor\":\"0x%04x\"}",
                       lo ? "," : "", name, type_name(p.deviceType), p.vendorID);
      if (w > 0 && (size_t)w < list_cap - lo) lo += (size_t)w;
    }
    if (!has_compute) continue;
    int r = rank(p.deviceType);
    if (r == 0 && !allow_cpu) continue;
    if (r > best_rank) { best_rank = r; best = (int)i; }
  }
  if (best < 0) return "only_cpu_device";
  g->phys = devs[best];
  vk.GetPhysicalDeviceProperties(g->phys, &g->props);
  vk.GetPhysicalDeviceMemoryProperties(g->phys, &g->memp);
  uint32_t qn = 0;
  RmQueueFamilyProperties q[32];
  vk.GetPhysicalDeviceQueueFamilyProperties(g->phys, &qn, NULL);
  if (qn > 32) qn = 32;
  vk.GetPhysicalDeviceQueueFamilyProperties(g->phys, &qn, q);
  g->qfam = 0;
  for (uint32_t k = 0; k < qn; k++) if (q[k].queueFlags & RM_QUEUE_COMPUTE_BIT) { g->qfam = k; break; }
  return NULL;
}

static const char *gpu_open(Gpu *g) {
  float prio = 1.0f;
  RmDeviceQueueCreateInfo qci = {RM_ST_DEVICE_QUEUE_CREATE_INFO, NULL, 0, g->qfam, 1, &prio};
  RmDeviceCreateInfo dci = {RM_ST_DEVICE_CREATE_INFO, NULL, 0, 1, &qci, 0, NULL, 0, NULL, NULL};
  if (vk.CreateDevice(g->phys, &dci, NULL, &g->dev) != RM_SUCCESS) return "device_failed";
#define D(name) LOAD_D(g->dev, name)
  D(DestroyDevice); D(GetDeviceQueue); D(CreateBuffer); D(GetBufferMemoryRequirements); D(AllocateMemory);
  D(BindBufferMemory); D(MapMemory); D(UnmapMemory); D(CreateShaderModule); D(CreateDescriptorSetLayout);
  D(CreatePipelineLayout); D(CreateComputePipelines); D(CreateDescriptorPool); D(AllocateDescriptorSets);
  D(UpdateDescriptorSets); D(CreateCommandPool); D(AllocateCommandBuffers); D(BeginCommandBuffer);
  D(EndCommandBuffer); D(ResetCommandBuffer); D(CmdBindPipeline); D(CmdBindDescriptorSets); D(CmdPushConstants);
  D(CmdDispatch); D(CmdCopyBuffer); D(CmdFillBuffer); D(CmdPipelineBarrier); D(CreateFence); D(ResetFences);
  D(WaitForFences); D(QueueSubmit); D(DeviceWaitIdle);
#undef D
  if (!vk.QueueSubmit || !vk.CmdDispatch || !vk.CreateComputePipelines) return "device_failed";
  vk.GetDeviceQueue(g->dev, g->qfam, 0, &g->queue);
  return NULL;
}

static int find_mem(const Gpu *g, uint32_t bits, RmFlags want, RmFlags prefer) {
  int fallback = -1;
  for (uint32_t i = 0; i < g->memp.memoryTypeCount; i++) {
    if (!(bits & (1u << i))) continue;
    RmFlags f = g->memp.memoryTypes[i].propertyFlags;
    if ((f & want) != want) continue;
    if ((f & prefer) == prefer) return (int)i;
    if (fallback < 0) fallback = (int)i;
  }
  return fallback;
}

static int make_buf(Gpu *g, Buf *b, uint64_t size, RmFlags usage, RmFlags want, RmFlags prefer) {
  memset(b, 0, sizeof *b);
  b->size = size;
  RmBufferCreateInfo bci = {RM_ST_BUFFER_CREATE_INFO, NULL, 0, size, usage, RM_SHARING_EXCLUSIVE, 0, NULL};
  if (vk.CreateBuffer(g->dev, &bci, NULL, &b->buf) != RM_SUCCESS) return -1;
  RmMemoryRequirements req;
  vk.GetBufferMemoryRequirements(g->dev, b->buf, &req);
  int mt = find_mem(g, req.memoryTypeBits, want, prefer);
  if (mt < 0) return -1;
  RmMemoryAllocateInfo mai = {RM_ST_MEMORY_ALLOCATE_INFO, NULL, req.size, (uint32_t)mt};
  if (vk.AllocateMemory(g->dev, &mai, NULL, &b->mem) != RM_SUCCESS) return -1;
  if (vk.BindBufferMemory(g->dev, b->buf, b->mem, 0) != RM_SUCCESS) return -1;
  if (want & RM_MEMORY_HOST_VISIBLE) {
    if (vk.MapMemory(g->dev, b->mem, 0, size, 0, &b->map) != RM_SUCCESS) return -1;
  }
  return 0;
}

typedef struct {
  Gpu g;
  Buf nodes, tris, mats, accum, staging;
  RmHandle pipe, layout, set, pool, fence;
  RmDisp cmd;
  uint32_t width, height, bounces, tri_count, node_count, depth;
} Tracer;

typedef struct { uint32_t frame, rowOffset, width, height, rows, bounces; } Push;

static int submit_and_wait(Tracer *t) {
  RmSubmitInfo si = {RM_ST_SUBMIT_INFO, NULL, 0, NULL, NULL, 1, &t->cmd, 0, NULL};
  if (vk.ResetFences(t->g.dev, 1, &t->fence) != RM_SUCCESS) return -1;
  if (vk.QueueSubmit(t->g.queue, 1, &si, t->fence) != RM_SUCCESS) return -1;
  for (;;) {
    int32_t r = vk.WaitForFences(t->g.dev, 1, &t->fence, 1, 5000000000ull);
    if (r == RM_SUCCESS) return 0;
    if (r != RM_TIMEOUT) return -1;
  }
}

static int begin(Tracer *t) {
  RmCommandBufferBeginInfo bi = {RM_ST_COMMAND_BUFFER_BEGIN_INFO, NULL, RM_COMMAND_BUFFER_ONE_TIME_SUBMIT, NULL};
  if (vk.ResetCommandBuffer(t->cmd, 0) != RM_SUCCESS) return -1;
  return vk.BeginCommandBuffer(t->cmd, &bi) == RM_SUCCESS ? 0 : -1;
}

static int upload(Tracer *t, Buf *dst, const void *src, uint64_t size) {
  memcpy(t->staging.map, src, (size_t)size);
  if (begin(t)) return -1;
  RmBufferCopy c = {0, 0, size};
  vk.CmdCopyBuffer(t->cmd, t->staging.buf, dst->buf, 1, &c);
  if (vk.EndCommandBuffer(t->cmd) != RM_SUCCESS) return -1;
  return submit_and_wait(t);
}

static const char *tracer_init(Tracer *t, int allow_cpu, uint32_t w, uint32_t h, uint32_t bounces) {
  const char *why = gpu_pick(&t->g, allow_cpu, NULL, 0);
  if (why) return why;
  if ((why = gpu_open(&t->g))) return why;
  t->width = w; t->height = h; t->bounces = bounces;

  TriList tl = {0};
  Mat mats[NUM_MATS];
  build_scene(&tl, mats);
  Node *nodes = build_bvh(tl.t, tl.n, &t->node_count, &t->depth);
  t->tri_count = tl.n;

  uint64_t nsz = sizeof(Node) * t->node_count, tsz = sizeof(Tri) * tl.n, msz = sizeof mats;
  uint64_t asz = 16ull * w * h;
  uint64_t big = nsz > tsz ? nsz : tsz;
  if (asz > big) big = asz;
  RmFlags storage = RM_BUFFER_USAGE_STORAGE | RM_BUFFER_USAGE_TRANSFER_DST | RM_BUFFER_USAGE_TRANSFER_SRC;
  if (make_buf(&t->g, &t->nodes, nsz, storage, 0, RM_MEMORY_DEVICE_LOCAL) ||
      make_buf(&t->g, &t->tris, tsz, storage, 0, RM_MEMORY_DEVICE_LOCAL) ||
      make_buf(&t->g, &t->mats, msz, storage, 0, RM_MEMORY_DEVICE_LOCAL) ||
      make_buf(&t->g, &t->accum, asz, storage, 0, RM_MEMORY_DEVICE_LOCAL) ||
      make_buf(&t->g, &t->staging, big, RM_BUFFER_USAGE_TRANSFER_SRC | RM_BUFFER_USAGE_TRANSFER_DST,
               RM_MEMORY_HOST_VISIBLE | RM_MEMORY_HOST_COHERENT, 0))
    return "memory_failed";

  RmCommandPoolCreateInfo cpi = {RM_ST_COMMAND_POOL_CREATE_INFO, NULL, RM_COMMAND_POOL_RESET_COMMAND_BUFFER, t->g.qfam};
  RmHandle cpool;
  if (vk.CreateCommandPool(t->g.dev, &cpi, NULL, &cpool) != RM_SUCCESS) return "device_failed";
  RmCommandBufferAllocateInfo cai = {RM_ST_COMMAND_BUFFER_ALLOCATE_INFO, NULL, cpool, RM_COMMAND_BUFFER_LEVEL_PRIMARY, 1};
  if (vk.AllocateCommandBuffers(t->g.dev, &cai, &t->cmd) != RM_SUCCESS) return "device_failed";
  RmFenceCreateInfo fci = {RM_ST_FENCE_CREATE_INFO, NULL, 0};
  if (vk.CreateFence(t->g.dev, &fci, NULL, &t->fence) != RM_SUCCESS) return "device_failed";

  if (upload(t, &t->nodes, nodes, nsz) || upload(t, &t->tris, tl.t, tsz) || upload(t, &t->mats, mats, msz))
    return "upload_failed";
  free(nodes);
  free(tl.t);
  if (begin(t)) return "upload_failed";
  vk.CmdFillBuffer(t->cmd, t->accum.buf, 0, asz, 0);
  RmMemoryBarrier mb = {RM_ST_MEMORY_BARRIER, NULL, RM_ACCESS_TRANSFER_WRITE, RM_ACCESS_SHADER_READ | RM_ACCESS_SHADER_WRITE};
  vk.CmdPipelineBarrier(t->cmd, RM_STAGE_TRANSFER, RM_STAGE_COMPUTE_SHADER, 0, 1, &mb, 0, NULL, 0, NULL);
  if (vk.EndCommandBuffer(t->cmd) != RM_SUCCESS || submit_and_wait(t)) return "upload_failed";

  if (sizeof PATHTRACE_SPV < 64) return "shader_missing";
  RmShaderModuleCreateInfo smi = {RM_ST_SHADER_MODULE_CREATE_INFO, NULL, 0, sizeof PATHTRACE_SPV, PATHTRACE_SPV};
  RmHandle mod;
  if (vk.CreateShaderModule(t->g.dev, &smi, NULL, &mod) != RM_SUCCESS) return "shader_failed";
  RmDescriptorSetLayoutBinding binds[4];
  for (uint32_t i = 0; i < 4; i++) {
    RmDescriptorSetLayoutBinding b = {i, RM_DESCRIPTOR_STORAGE_BUFFER, 1, RM_SHADER_STAGE_COMPUTE, NULL};
    binds[i] = b;
  }
  RmDescriptorSetLayoutCreateInfo dli = {RM_ST_DESCRIPTOR_SET_LAYOUT_CREATE_INFO, NULL, 0, 4, binds};
  RmHandle dsl;
  if (vk.CreateDescriptorSetLayout(t->g.dev, &dli, NULL, &dsl) != RM_SUCCESS) return "shader_failed";
  RmPushConstantRange pcr = {RM_SHADER_STAGE_COMPUTE, 0, sizeof(Push)};
  RmPipelineLayoutCreateInfo pli = {RM_ST_PIPELINE_LAYOUT_CREATE_INFO, NULL, 0, 1, &dsl, 1, &pcr};
  if (vk.CreatePipelineLayout(t->g.dev, &pli, NULL, &t->layout) != RM_SUCCESS) return "shader_failed";
  RmComputePipelineCreateInfo cpci = {
      RM_ST_COMPUTE_PIPELINE_CREATE_INFO, NULL, 0,
      {RM_ST_PIPELINE_SHADER_STAGE_CREATE_INFO, NULL, 0, RM_SHADER_STAGE_COMPUTE, mod, "main", NULL},
      t->layout, 0, -1};
  if (vk.CreateComputePipelines(t->g.dev, 0, 1, &cpci, NULL, &t->pipe) != RM_SUCCESS) return "shader_failed";
  RmDescriptorPoolSize ps = {RM_DESCRIPTOR_STORAGE_BUFFER, 4};
  RmDescriptorPoolCreateInfo dpi = {RM_ST_DESCRIPTOR_POOL_CREATE_INFO, NULL, 0, 1, 1, &ps};
  if (vk.CreateDescriptorPool(t->g.dev, &dpi, NULL, &t->pool) != RM_SUCCESS) return "shader_failed";
  RmDescriptorSetAllocateInfo dai = {RM_ST_DESCRIPTOR_SET_ALLOCATE_INFO, NULL, t->pool, 1, &dsl};
  if (vk.AllocateDescriptorSets(t->g.dev, &dai, &t->set) != RM_SUCCESS) return "shader_failed";
  Buf *bufs[4] = {&t->nodes, &t->tris, &t->mats, &t->accum};
  RmDescriptorBufferInfo infos[4];
  RmWriteDescriptorSet wr[4];
  for (int i = 0; i < 4; i++) {
    RmDescriptorBufferInfo bi = {bufs[i]->buf, 0, bufs[i]->size};
    infos[i] = bi;
    RmWriteDescriptorSet w2 = {RM_ST_WRITE_DESCRIPTOR_SET, NULL, t->set, (uint32_t)i, 0, 1,
                               RM_DESCRIPTOR_STORAGE_BUFFER, NULL, &infos[i], NULL};
    wr[i] = w2;
  }
  vk.UpdateDescriptorSets(t->g.dev, 4, wr, 0, NULL);
  return NULL;
}

/* One slab of rows of one frame. */
static int dispatch(Tracer *t, uint32_t frame, uint32_t row, uint32_t rows) {
  if (begin(t)) return -1;
  RmMemoryBarrier mb = {RM_ST_MEMORY_BARRIER, NULL, RM_ACCESS_SHADER_WRITE, RM_ACCESS_SHADER_READ | RM_ACCESS_SHADER_WRITE};
  vk.CmdPipelineBarrier(t->cmd, RM_STAGE_COMPUTE_SHADER, RM_STAGE_COMPUTE_SHADER, 0, 1, &mb, 0, NULL, 0, NULL);
  vk.CmdBindPipeline(t->cmd, RM_PIPELINE_BIND_POINT_COMPUTE, t->pipe);
  vk.CmdBindDescriptorSets(t->cmd, RM_PIPELINE_BIND_POINT_COMPUTE, t->layout, 0, 1, &t->set, 0, NULL);
  Push p = {frame, row, t->width, t->height, rows, t->bounces};
  vk.CmdPushConstants(t->cmd, t->layout, RM_SHADER_STAGE_COMPUTE, 0, sizeof p, &p);
  vk.CmdDispatch(t->cmd, (t->width + 7) / 8, (rows + 7) / 8, 1);
  if (vk.EndCommandBuffer(t->cmd) != RM_SUCCESS) return -1;
  return submit_and_wait(t);
}

/* Renders whole frames, slab by slab, aiming at ~15 ms per submit. Calls back after each slab
 * with the paths traced so far; stops after `frames` frames (0 = never). */
static int render(Tracer *t, uint32_t frames, int fd) {
  uint32_t rows = t->height < 16 ? t->height : 16;
  uint64_t paths = 0;
  double last_pub = 0.0;
  for (uint32_t frame = 0; frames == 0 || frame < frames; frame++) {
    for (uint32_t row = 0; row < t->height;) {
      uint32_t n = rows;
      if (row + n > t->height) n = t->height - row;
      double t0 = now_s();
      if (dispatch(t, frame, row, n)) return -1;
      double ms = (now_s() - t0) * 1000.0;
      row += n;
      paths += (uint64_t)t->width * n;
      double target = 15.0;
      if (ms < target * 0.5 && rows < t->height) rows = rows * 2 > t->height ? t->height : rows * 2;
      else if (ms > target * 2.0 && rows > 8) rows /= 2;
      if (fd >= 0) {
        double now = now_s();
        if (now - last_pub > 0.1) { publish(fd, paths); last_pub = now; }
      }
    }
  }
  if (fd >= 0) publish(fd, paths);
  return 0;
}

/* ------------------------------------------------------------------ commands */
static uint32_t arg_u32(int argc, char **argv, const char *flag, uint32_t def, uint32_t lo, uint32_t hi) {
  for (int i = 2; i + 1 < argc; i++) {
    if (strcmp(argv[i], flag) == 0) {
      char *end = NULL;
      unsigned long v = strtoul(argv[i + 1], &end, 10);
      if (end && *end == 0 && v >= lo && v <= hi) return (uint32_t)v;
    }
  }
  return def;
}

static int has_flag(int argc, char **argv, const char *flag) {
  for (int i = 2; i < argc; i++) if (strcmp(argv[i], flag) == 0) return 1;
  return 0;
}

static int cmd_probe(int allow_cpu) {
  Gpu g;
  char list[4096];
  const char *why = gpu_pick(&g, allow_cpu, list, sizeof list);
  if (why) {
    printf("{\"ok\":false,\"reason\":\"%s\",\"devices\":[%s]}\n", why, g.inst ? list : "");
    fflush(stdout);
    return 2;
  }
  char name[600];
  json_escape(g.props.deviceName, name, sizeof name);
  uint32_t a = g.props.apiVersion;
  printf("{\"ok\":true,\"device\":\"%s\",\"type\":\"%s\",\"vendor\":\"0x%04x\",\"api\":\"%u.%u.%u\","
         "\"devices\":[%s]}\n",
         name, type_name(g.props.deviceType), g.props.vendorID, (a >> 22) & 0x7f, (a >> 12) & 0x3ff, a & 0xfff, list);
  fflush(stdout);
  if (vk.DestroyInstance) vk.DestroyInstance(g.inst, NULL);
  return 0;
}

static int cmd_run(int argc, char **argv) {
  const char *counter = argv[argc - 1];
  int fd = open(counter, O_WRONLY | O_CREAT, 0600);
  if (fd < 0) return fail("counter_file");
  Tracer t;
  memset(&t, 0, sizeof t);
  const char *why = tracer_init(&t, has_flag(argc, argv, "--allow-cpu"), arg_u32(argc, argv, "--width", 1920, 8, 7680),
                                arg_u32(argc, argv, "--height", 1080, 8, 4320), arg_u32(argc, argv, "--bounces", 4, 1, 16));
  if (why) return fail(why);
  char name[600];
  json_escape(t.g.props.deviceName, name, sizeof name);
  printf("{\"ok\":true,\"device\":\"%s\",\"type\":\"%s\",\"triangles\":%u,\"bvh_nodes\":%u,\"bvh_depth\":%u}\n",
         name, type_name(t.g.props.deviceType), t.tri_count, t.node_count, t.depth);
  fflush(stdout);
  if (render(&t, 0, fd)) return fail("device_lost");
  return 0;
}

static int cmd_check(int argc, char **argv) {
  Tracer t;
  memset(&t, 0, sizeof t);
  uint32_t w = arg_u32(argc, argv, "--width", 64, 8, 1024), h = arg_u32(argc, argv, "--height", 48, 8, 1024);
  uint32_t frames = arg_u32(argc, argv, "--frames", 4, 1, 1000);
  const char *why = tracer_init(&t, has_flag(argc, argv, "--allow-cpu"), w, h, 4);
  if (why) return fail(why);
  double t0 = now_s();
  if (render(&t, frames, -1)) return fail("device_lost");
  double secs = now_s() - t0;
  if (begin(&t)) return fail("device_lost");
  RmMemoryBarrier mb = {RM_ST_MEMORY_BARRIER, NULL, RM_ACCESS_SHADER_WRITE, RM_ACCESS_TRANSFER_READ};
  vk.CmdPipelineBarrier(t.cmd, RM_STAGE_COMPUTE_SHADER, RM_STAGE_TRANSFER, 0, 1, &mb, 0, NULL, 0, NULL);
  RmBufferCopy c = {0, 0, t.accum.size};
  vk.CmdCopyBuffer(t.cmd, t.accum.buf, t.staging.buf, 1, &c);
  RmMemoryBarrier hb = {RM_ST_MEMORY_BARRIER, NULL, RM_ACCESS_TRANSFER_WRITE, RM_ACCESS_HOST_READ};
  vk.CmdPipelineBarrier(t.cmd, RM_STAGE_TRANSFER, RM_STAGE_HOST, 0, 1, &hb, 0, NULL, 0, NULL);
  if (vk.EndCommandBuffer(t.cmd) != RM_SUCCESS || submit_and_wait(&t)) return fail("device_lost");
  const float *px = (const float *)t.staging.map;
  double sum = 0.0;
  uint64_t bad = 0, lit = 0, samples_ok = 0;
  for (uint64_t i = 0; i < (uint64_t)w * h; i++) {
    const float *p = px + 4 * i;
    if (!isfinite(p[0]) || !isfinite(p[1]) || !isfinite(p[2]) || !isfinite(p[3])) { bad++; continue; }
    if (p[3] == (float)frames) samples_ok++;
    float y = (0.2126f * p[0] + 0.7152f * p[1] + 0.0722f * p[2]) / (float)frames;
    sum += y;
    if (y > 0.01f) lit++;
  }
  const char *ppm = NULL;
  for (int i = 2; i + 1 < argc; i++) if (strcmp(argv[i], "--ppm") == 0) ppm = argv[i + 1];
  if (ppm) {
    FILE *f = fopen(ppm, "wb");
    if (f) {
      fprintf(f, "P6\n%u %u\n255\n", w, h);
      for (uint64_t i = 0; i < (uint64_t)w * h; i++) {
        for (int c = 0; c < 3; c++) {
          float v = px[4 * i + c] / (float)frames;
          v = isfinite(v) ? v / (1.0f + v) : 0.0f;          /* Reinhard */
          v = powf(v < 0 ? 0 : v, 1.0f / 2.2f);
          fputc((int)(v * 255.0f + 0.5f), f);
        }
      }
      fclose(f);
    }
  }
  char name[600];
  json_escape(t.g.props.deviceName, name, sizeof name);
  printf("{\"ok\":true,\"device\":\"%s\",\"type\":\"%s\",\"width\":%u,\"height\":%u,\"frames\":%u,"
         "\"triangles\":%u,\"bvh_nodes\":%u,\"bvh_depth\":%u,\"mean\":%.5f,\"lit\":%llu,\"not_finite\":%llu,"
         "\"full_samples\":%llu,\"seconds\":%.3f}\n",
         name, type_name(t.g.props.deviceType), w, h, frames, t.tri_count, t.node_count, t.depth,
         sum / (double)((uint64_t)w * h), (unsigned long long)lit, (unsigned long long)bad,
         (unsigned long long)samples_ok, secs);
  fflush(stdout);
  vk.DeviceWaitIdle(t.g.dev);
  return 0;
}

int main(int argc, char **argv) {
  if (argc >= 2 && strcmp(argv[1], "probe") == 0) return cmd_probe(has_flag(argc, argv, "--allow-cpu"));
  if (argc >= 3 && strcmp(argv[1], "run") == 0) return cmd_run(argc, argv);
  if (argc >= 2 && strcmp(argv[1], "check") == 0) return cmd_check(argc, argv);
  fprintf(stderr, "usage: vk_pathtrace probe|run|check [options] [counter-file]\n");
  return 64;
}
