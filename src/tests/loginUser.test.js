const User = require('../models/UserAuth');

jest.mock('../models/UserAuth',()=>(
  {
    findOne:jest.fn()
  }
))

jest.mock('../models/Outbox',()=>({}));

jest.mock('../utils/email',()=>(
  {
    sendVerificationEmail: jest.fn()
  }
))

jest.mock('../utils/kafka/topics',()=>(
  {
    KAFKA_TOPICS:{}
  }
))
jest.mock('../services/emailProducer',()=> jest.fn());

jest.mock('../utils/cache',()=>({
  setCache:jest.fn()
}))

jest.mock('../services/userService',()=>(
  {
    createUser: jest.fn(),
    getuser:jest.fn()
  }
))

const {
  loginUser
} = require('../controllers/userAuthController');


describe('FoodStck Auth-login controller', () => {
  afterEach(
    ()=>{
      jest.clearAllMocks();
    }
  );

  test('should return 400 if user does not exits',async ()=>{
    User.findOne.mockResolvedValue(null);
    const req = {
      body:{
        email:"abc@gmail.com",
        password:"abc"
      }
    };

    const res = {
      status:jest.fn().mockReturnThis(),
      json:jest.fn()
    }

    await loginUser(req,res);


    expect(User.findOne).toHaveBeenCalledWith(
      {
        email:"abc@gmail.com"
      }
    );

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith(
      {
        message:"User is not found"
      }
    )
  })
});
