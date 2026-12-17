import {EC2Client,DescribeInstancesCommand} from '@aws-sdk/client-ec2'
import {STSClient,AssumeRoleCommand} from '@aws-sdk/client-sts'
import {ClientSecretCredential} from '@azure/identity'
import {ComputeManagementClient} from '@azure/arm-compute'
import {linux,route} from './routes.js'
import {db} from '../../database/connection.js'
import {audit} from '../../services/audit.service.js'

export async function discover(provider,env=process.env,client) {
  const rows=[]
  if(provider==='aws'){
    const region=env.AWS_REGION
    if(!client){
      if(!env.AWS_ROLE_ARN||!region)throw Error('Configure AWS_ROLE_ARN and AWS_REGION')
      const sts=new STSClient({region})
      const {Credentials:c}=await sts.send(new AssumeRoleCommand({RoleArn:env.AWS_ROLE_ARN,RoleSessionName:'DeployConsoleInventory'}))
      client=new EC2Client({region,credentials:{accessKeyId:c.AccessKeyId,secretAccessKey:c.SecretAccessKey,sessionToken:c.SessionToken}})
    }
    let NextToken
    do {
      const result=await client.send(new DescribeInstancesCommand({NextToken}))
      for(const group of result.Reservations||[])for(const vm of group.Instances||[]){
        rows.push({id:[provider,group.OwnerId,region,vm.InstanceId].join(':'),name:vm.Tags?.find(t=>t.Key==='Name')?.Value||vm.InstanceId,
          region,address:vm.PrivateIpAddress||vm.PublicIpAddress||null,size:vm.InstanceType})
      }
      NextToken=result.NextToken
    }while(NextToken)
  }else if(provider==='azure'){
    if(!client){
      const {AZURE_TENANT_ID:tenant,AZURE_CLIENT_ID:id,AZURE_CLIENT_SECRET:secret,AZURE_SUBSCRIPTION_ID:subscription}=env
      if(!tenant||!id||!secret||!subscription)throw Error('Configure Azure service principal and subscription')
      client=new ComputeManagementClient(new ClientSecretCredential(tenant,id,secret),subscription)
    }
    for await(const vm of client.virtualMachines.listAll())
      rows.push({id:vm.id,name:vm.name,region:vm.location,address:null,size:vm.hardwareProfile?.vmSize||null})
  }else throw Error('Unsupported cloud provider')
  return rows
}
linux.get('/inventory',route(()=>db.rows('SELECT * FROM CloudInventory ORDER BY DisplayName')))
linux.post('/import',route(async req=>{
  const {provider}=req.body
  if(!['aws','azure'].includes(provider)) throw Error('Select AWS or Azure')
  let rows
  try {rows=await discover(provider)}
  catch {throw Error('Discovery failed. Check provider credentials, region and read permissions.')}
  await db.tx(async query=>{
    for(const row of rows){
      const params={...row,provider}
      const updated=await query('UPDATE CloudInventory SET DisplayName=@name,Region=@region,Address=@address,MachineType=@size WHERE ResourceId=@id',params)
      if(!updated.rowsAffected[0])await query('INSERT INTO CloudInventory (ResourceId,Provider,DisplayName,Region,Address,MachineType) VALUES (@id,@provider,@name,@region,@address,@size)',params)
    }
  })
  await audit(req,'VM_IMPORT',{details:{provider,count:rows.length}})
  return {count:rows.length}
}))

