// Fresh deploy: Storage + Linux Function App + Azure OpenAI account + model deployment

param namePrefix string = 'demo'
param location string = resourceGroup().location

// Functions (JavaScript)
param functionsWorker string = 'node'
param nodeMajor string = '20'                  // 18 or 20
param hostingPlanSkuName string = 'Y1'         // 'Y1' (Consumption) or 'EP1/EP2/EP3' (Premium)
var hostingPlanSkuTier = startsWith(hostingPlanSkuName, 'EP') ? 'ElasticPremium' : 'Dynamic'
var isPremiumLinux = startsWith(hostingPlanSkuName, 'EP')

// Azure OpenAI
param aoaiLocation string = 'eastus'           // set to a region where you have AOAI quota
param aoaiModelName string = 'gpt-4o'
param aoaiModelVersion string = '2024-08-06'
param aoaiApiVersion string = '2024-08-01-preview'

// ----- Names -----
var suffix = substring(uniqueString(resourceGroup().id), 0, 6)
var planName = '${namePrefix}-plan-${suffix}'
var funcName = '${namePrefix}-func-${suffix}'
var storageNameRaw = toLower(replace('${namePrefix}st${suffix}', '-', ''))
var storageName = length(storageNameRaw) > 24 ? substring(storageNameRaw, 0, 24) : storageNameRaw
var aoaiName = toLower(replace('${namePrefix}aoai${suffix}', '-', ''))

// ----- Storage -----
resource stg 'Microsoft.Storage/storageAccounts@2023-04-01' = {
  name: storageName
  location: location
  sku: { name: 'Standard_LRS' }
  kind: 'StorageV2'
  properties: {
    allowBlobPublicAccess: false
    minimumTlsVersion: 'TLS1_2'
  }
}
var storageConn = 'DefaultEndpointsProtocol=https;AccountName=${stg.name};AccountKey=${stg.listKeys().keys[0].value};EndpointSuffix=${environment().suffixes.storage}'

// ----- Plan -----
resource plan 'Microsoft.Web/serverfarms@2023-01-01' = {
  name: planName
  location: location
  kind: 'functionapp'
  sku: {
    name: hostingPlanSkuName
    tier: hostingPlanSkuTier
  }
  properties: {
    reserved: isPremiumLinux // required for Linux on EP*, harmless on Y1
  }
}

// ----- Function App (Linux, JS) -----
resource func 'Microsoft.Web/sites@2023-01-01' = {
  name: funcName
  location: location
  kind: 'functionapp,linux'
  properties: {
    serverFarmId: plan.id
    httpsOnly: true
    siteConfig: {
      linuxFxVersion: 'Node|${nodeMajor}'
      ftpsState: 'Disabled'
      minTlsVersion: '1.2'
      appSettings: [
        { name: 'FUNCTIONS_WORKER_RUNTIME', value: functionsWorker }
        { name: 'FUNCTIONS_EXTENSION_VERSION', value: '~4' }
        { name: 'WEBSITE_RUN_FROM_PACKAGE', value: '1' }
        { name: 'WEBSITE_NODE_DEFAULT_VERSION', value: '~${nodeMajor}' }
        { name: 'AzureWebJobsStorage', value: storageConn }
      ]
    }
  }
}

// ----- Azure OpenAI account (created in this RG) -----
resource aoai 'Microsoft.CognitiveServices/accounts@2023-05-01' = {
  name: aoaiName
  location: aoaiLocation
  kind: 'OpenAI'
  sku: { name: 'S0' }
  properties: {
    publicNetworkAccess: 'Enabled'
  }
}

// ----- Azure OpenAI model deployment -----
resource aoaiDeployment 'Microsoft.CognitiveServices/accounts/deployments@2023-05-01' = {
  name: 'gpt4o'
  parent: aoai
  properties: {
    model: {
      name: aoaiModelName
      version: aoaiModelVersion
      format: 'OpenAI'
    }
  }
}

// ----- Patch Function App with AOAI settings -----
var aoaiEndpoint = 'https://${aoai.name}.openai.azure.com'
var aoaiKey = aoai.listKeys().key1

resource funcAppSettings 'Microsoft.Web/sites/config@2023-01-01' = {
  name: 'appsettings'
  parent: func
  properties: {
    AZURE_OPENAI_ENDPOINT: aoaiEndpoint
    AZURE_OPENAI_API_KEY: aoaiKey
    AZURE_OPENAI_DEPLOYMENT: aoaiDeployment.name
    AZURE_OPENAI_API_VERSION: aoaiApiVersion
  }
}

// ----- Outputs -----
output functionAppName string = func.name
output defaultHostname string = func.properties.defaultHostName
output storageAccountName string = stg.name
output aoaiAccountName string = aoai.name
output aoaiDeploymentId string = aoaiDeployment.id
