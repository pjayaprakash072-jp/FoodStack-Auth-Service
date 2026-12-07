const User = require('../models/UserAuth')
const Outbox = require('../models/Outbox');
const mongoose = require('mongoose')
const bcrypt = require('bcryptjs');
const crypto = require('crypto')
const {sendVerificationEmail} = require('../utils/email');
const {KAFKA_TOPICS} = require('../utils/kafka/topics')
const sendEmailJob = require('../services/emailProducer')
const {setCache} = require('../utils/cache')
const jwt = require("jsonwebtoken")
// const sendWhatsAppMessage = require('../utils/whatsapp')
const {
    createUser,
    getUser
} = require('../services/userService')

const useQueues = false;
const createUserAuth = async(req,res)=>{

    const session = await mongoose.startSession();
    try{
        const {
            name,
            email:email1,
            password,
            phone
        } = req.body;
        if(!name || !email1|| !password){
            return res.status(400).json(
                {
                    message:"Name, email and password are required!"
                }
            )
        }
        const email = email1.trim().toLowerCase();
        const existingUser = await User.findOne({email});
        if(existingUser){
            return res.status(400).json(
                {
                    message:"User with this email already Exists."
                }
            )
        }
        const hashedPassword = await bcrypt.hash(password,10);
        const verificationToken = crypto.randomBytes(32).toString("hex");
        const verificationTokenExpires = new Date(
            Date.now()+ 10*60*1000
        )
        const verificationURL = `${process.env.FRONTEND_URL_CLIENT}/verify-email/${verificationToken}`

        const regEventId = crypto.randomUUID();
        const emailEventId = crypto.randomUUID();
        let savedUser ;
        await session.withTransaction(
            async ()=>{

                const [user] = await User.create(       // we used the [name] ie in [] because we can create many documents at a time in mongodb.
                    [
                        {
                            name,
                            email,
                            password:hashedPassword,
                            phone,
                            authProvider:"local",
                            emailVerificationToken:verificationToken,
                            emailVerificationExpires:verificationTokenExpires,
                            registrationStatus:"PENDING"
                        }
                    ],
                    {session}
                );

                savedUser = user;

                const registrationEvent = {
                    eventId: regEventId,
                    eventType:"USER_REGISTRATION_REQUESTED",
                    authId:user._id.toString(),
                    occurredAt: new Date().toISOString(),
                    data:{
                        name,
                        email,
                        phone,
                    }
                }
                const emailEvent = {
                    eventId: emailEventId,
                    eventType:"VERIFY_EMAIL",
                    occurredAt: new Date().toISOString(),
                    data:{
                        name,
                        email,
                        verificationURL
                    }
                }
                await Outbox.create(
                    [
                        {
                            eventId: registrationEvent.eventId,
                            eventType:registrationEvent.eventType,
                            topic: KAFKA_TOPICS.USER_REG_REQ,
                            payload:registrationEvent
                        },
                        {
                            eventId: emailEvent.eventId,
                            eventType:emailEvent.eventType,
                            topic: KAFKA_TOPICS.EMAIL_REQUESTS,
                            payload:emailEvent
                        }
                    ],
                    {
                        session,
                        ordered:true
                    }
                )
            }
        )
        // const response = await createUser({name,email,phone},user._id);
        res.status(202).json(
            {
                message:"user Created Successfull! Please Verify email",
                registrationStatus:savedUser.registrationStatus,
                authId:savedUser._id
            }
        )
    }catch(err){
        console.log("Error",err);
        res.status(500).json(
            {
                message:"Internal server Error, Failed to create User/Customer!" , 
                error:err.message
            }
        )
    }finally{
        await session.endSession();
    }
}

const loginUser = async(req,res)=>{
    try {
        const {email,password} = req.body;
        const user = await User.findOne({email});
        if(!user){
            return res.status(400).json(
                {
                    message: "User is not found"
                }
            )
        }
        if(!user.isVerified){
            const verificationToken = crypto.randomBytes(32).toString("hex");
            const verificationTokenExpires = new Date(
                Date.now()+10*60*1000
            )
            user.emailVerificationToken = verificationToken;
            user.emailVerificationExpires = verificationTokenExpires;
            user.save();
            const verificationURL = `${process.env.FRONTEND_URL_CLIENT}/verify-email/${verificationToken}`
            if(useQueues){
                await sendEmailJob(
                    {
                        type:"VERIFY_EMAIL",
                        data:{
                            name:user.name,
                            email,
                            verificationURL
                        }
                    }
                )
            }else{
                try{
                    await sendVerificationEmail(email,user.name,verificationURL)
                }catch(err){
                    console.log("Email sent Failed")
                }
            }
            return res.status(400).json(
                {
                    message:"Verification link is sent ot your email,Please verify your email before logging in."
                }
            )
        }
        const isMatch = await bcrypt.compare(password || "",user.password);
        if(!isMatch){
            return res.status(401).json(
                {
                    message:"Invalid Email or password"
                }
            )
        }
        const sessionId = crypto.randomUUID();
        await setCache(
            `${user.role}:session:${user._id}`,
            sessionId,
            3600
        )
        const token = jwt.sign(
            {
                id:user._id,
                role:user.role,
                sessionId:sessionId
            },process.env.JWT_SECRET,
            {
                expiresIn:'1h'
            }
        )
        const fetchUser = await getUser(token);
        if(!fetchUser || !fetchUser.user){
            return res.status(400).json(
                {
                    message:" User profile not found!"
                }
            )
        }
        res.status(200).json(
            {
                message:"User logged in successfully!",
                token,
                user:fetchUser.user
            }
        )
    } catch (error) {
        console.log("Error in User LoginP",error);
        res.status(500).json(
            {
                message:"Internal server Error, Failed to Loding User!",
                error:error.message
            }
        )
    }
}

const verifyUserEmail = async(req,res)=>{
    try {
        const {verificationToken} = req.params;
        const user = await User.findOne(
            {
                emailVerificationToken:verificationToken
            }
        )
        if(!user){
            return res.status(400).json(
                {
                    message:"Invalid verification link or token already used."
                }
            )
        }
        if(!user.emailVerificationExpires || user.emailVerificationExpires < new Date()){
            return res.status(400).json(
                {
                    message:"Verification link has expired."
                }
            )
        }
        user.isVerified = true;
        user.emailVerificationToken = null;
        user.emailVerificationExpires= null;

        await user.save();
        res.status(200).json(
            {
                message:"Email verified successfully!"
            }
        )

    } catch (error) {
        console.log("Email Verification Error",error);
        res.status(500).json(
            {
                message:"Internal server error, Failed to verify User Email!",
                error:error.message
            }
        )
    }
}
const updateUserAuth = async(req,res)=>{
    try {
        const id = req.authId;
        const userAuth = await User.findById(id);
        if(!userAuth){
            return res.status(400).json(
                {
                    message:"UserAuth not found!"
                }
            )
        }
        const {password, ...otherFields} = req.body;
        Object.assign(userAuth,otherFields);
        if(password){
            const hashedPassword = await bcrypt.hash(password,10);
            userAuth.password = hashedPassword;
        }
        await userAuth.save();
        res.status(200).json(
            {
                message:"usrAuth updated successfully!",
                userAuth
            }
        )
    } catch (error) {
        console.log("Failed to update UserAuth",error);
        res.status(500).json(
            {
                message:"Internal server error, Failed to update Userauth",
                error:error.message
            }
        )
    }
}
module.exports = {
    createUserAuth,
    loginUser,
    verifyUserEmail,
    updateUserAuth
}