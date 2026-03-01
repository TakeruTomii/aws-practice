exports.handler = async (event) => {
  const method = event.httpMethod
  const userId = event.pathParameters?.userId
  const body = event.body

  try {
     if (method === 'GET' && userId) {
      return await getUser(userId)
     } else if (method === 'GET') {
      return await listUsers()
     } else if (method === 'POST') {
      return await createUser(body)
     } else if (method === 'PUT' && userId) {
      return await updateUser(userId, body)
     } else if (method === 'DELETE' && userId) {
      return await deleteUser(userId)
     } else {
      return jsonResponse(405, { message: 'Method or path not supported'})
     }
  } catch (error) {
    console.error(error)
    return jsonResponse(500, { message: 'Internal server error'})
  }
}

const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const { 
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  UpdateCommand,
  DeleteCommand,
  ScanCommand,
} = require('@aws-sdk/lib-dynamodb');
const { randomUUID } = require('crypto');

const client = new DynamoDBClient({});
const docClient = DynamoDBDocumentClient.from(client);
const TABLE_NAME = process.env.TABLE_NAME;

function jsonResponse(statusCode, data) {
  return {
    statusCode,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  }
}

async function listUsers() {
  const { Items } = await docClient.send(
    new ScanCommand({ TableName: TABLE_NAME })
  )
  return jsonResponse(200, Items);
}

async function getUser(userId) {
  const { Item } = await docClient.send(
    new GetCommand({
      TableName: TABLE_NAME,
      Key: { userId },
    })
  )

  if (!Item) {
    return jsonResponse(404, { message: 'User not found'})
  }

  return jsonResponse(200, Item)
}

async function createUser(body) {
  let data
  try {
    data = typeof body === 'string' ? JSON.parse(body) : body
  } catch {
    return jsonResponse(400, { message: 'Invalid JSON body'})
  }
  if (!data.name || !data.email) {
    return jsonResponse(400, { message: 'Name and email are required'})
  }

  const userId = randomUUID()
  const item = {
    userId,
    name: data.name,
    email: data.email,
  }
  await docClient.send(
    new PutCommand({
      TableName: TABLE_NAME,
      Item: item,
    })
  )
  return jsonResponse(201, item)
}

async function updateUser(userId, body) {
  let data
  try {
    data = typeof body === 'string' ? JSON.parse(body) : body
  } catch {
    return jsonResponse(400, { message: 'Invalid JSON body'})
  }

  if (!data.name || !data.email) {
    return jsonResponse(400, { message: 'Name and email are required'})
  }

  const { Attributes } = await docClient.send(
    new UpdateCommand({
      TableName: TABLE_NAME,
      Key: { userId },
      UpdateExpression: 'set #name = :name, #email = :email',
      ExpressionAttributeNames: { '#name': 'name', '#email': 'email' },
      ExpressionAttributeValues: { ':name': data.name, ':email': data.email },
      ReturnValues: 'ALL_NEW',
    })
  )
  return jsonResponse(200, Attributes)
}

async function deleteUser(userId) {
  await docClient.send(
    new DeleteCommand({
      TableName: TABLE_NAME,
      Key: { userId },
    })
  )
  return jsonResponse(200, { userId })
}